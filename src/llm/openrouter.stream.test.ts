import { describe, expect, it } from "vitest";
import { OpenRouterClient } from "./openrouter";
import { RateLimiter } from "./rateLimiter";

/** A text/event-stream response delivered in the given pieces (to test splits mid-line). */
function sse(pieces: string[]) {
  const enc = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(ctrl) {
        for (const p of pieces) ctrl.enqueue(enc.encode(p));
        ctrl.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}
const signal = () => new AbortController().signal;
const client = (res: () => Response) => new OpenRouterClient(() => "k", async () => res(), { freeLimiter: new RateLimiter(1000, 1) });
const chunk = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;

describe("OpenRouter streaming", () => {
  it("assembles reasoning and content, forwards deltas, reads usage, ignores keep-alives", async () => {
    const body =
      ": OPENROUTER PROCESSING\n\n" +
      chunk({ choices: [{ delta: { reasoning: "Threats: " } }] }) +
      chunk({ choices: [{ delta: { reasoning: "none." } }] }) +
      ": OPENROUTER PROCESSING\n\n" +
      chunk({ choices: [{ delta: { content: "MOVE: " } }] }) +
      chunk({ choices: [{ delta: { content: "e4" } }] }) +
      chunk({ choices: [{ delta: {} }], usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0 } }) +
      "data: [DONE]\n\n";
    // Split into awkward 7-byte pieces so events straddle reads.
    const pieces = body.match(/[\s\S]{1,7}/g)!;
    const deltas: unknown[] = [];
    const res = await client(() => sse(pieces)).chat({ model: "m", messages: [], signal: signal(), onDelta: (d) => deltas.push(d) });
    expect(res).toEqual({ text: "MOVE: e4", reasoning: "Threats: none.", usage: { promptTokens: 100, completionTokens: 20, costUsd: 0 } });
    expect(deltas).toEqual([{ reasoning: "Threats: " }, { reasoning: "none." }, { content: "MOVE: " }, { content: "e4" }]);
  });

  it("handles CRLF line endings and a stream that ends without [DONE]", async () => {
    const res = await client(() => sse([`data: ${JSON.stringify({ choices: [{ delta: { content: "Nf3" } }] })}\r\n\r\n`])).chat({
      model: "m",
      messages: [],
      signal: signal(),
    });
    expect(res).toEqual({ text: "Nf3" });
  });

  it("throws on an error chunk mid-stream, naming the model and provider", async () => {
    const body =
      chunk({ choices: [{ delta: { content: "MO" } }] }) +
      chunk({ error: { message: "Provider disconnected", metadata: { provider_name: "Nvidia" } }, choices: [{ finish_reason: "error" }] });
    await expect(client(() => sse([body])).chat({ model: "x/y:free", messages: [], signal: signal() })).rejects.toThrow(
      "OpenRouter (x/y:free): Provider disconnected [Nvidia]",
    );
  });

  it("says when the provider ended the reply at its length limit", async () => {
    const body = chunk({ choices: [{ delta: { reasoning: "Let's reconstruct the board…" } }] }) + chunk({ choices: [{ delta: {}, finish_reason: "length" }] }) + "data: [DONE]\n\n";
    const res = await client(() => sse([body])).chat({ model: "m", messages: [], signal: signal() });
    expect(res).toEqual({ text: "", reasoning: "Let's reconstruct the board…", hitTokenLimit: true });
  });

  it("asks for a strict JSON schema, only from providers that enforce it", async () => {
    let sent: Record<string, unknown> = {};
    const c = new OpenRouterClient(() => "k", async (_u, init) => {
      sent = JSON.parse(init.body as string);
      return sse(["data: [DONE]\n\n"]);
    });
    const schema = { type: "object", properties: { move: { type: "string", enum: ["e4"] } }, required: ["move"], additionalProperties: false };
    await c.chat({ model: "m", messages: [], signal: signal(), responseFormat: { name: "chess_move", schema } });
    expect(sent.response_format).toEqual({ type: "json_schema", json_schema: { name: "chess_move", strict: true, schema } });
    expect(sent.provider).toEqual({ require_parameters: true });
  });

  it("steps down to JSON mode, then to the prompt alone, when the providers refuse the format, and remembers it", async () => {
    const sent: Record<string, unknown>[] = [];
    const refuse = () =>
      new Response(JSON.stringify({ error: { message: "No endpoints found that can handle the requested parameters.", code: 404 } }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    const c = new OpenRouterClient(() => "k", async (_u, init) => {
      sent.push(JSON.parse(init.body as string));
      return sent.length <= 2 ? refuse() : sse([chunk({ choices: [{ delta: { content: '{"move":"e4"}' } }] }), "data: [DONE]\n\n"]);
    });
    const responseFormat = { name: "chess_move", schema: { type: "object" } };
    const res = await c.chat({ model: "x/y", messages: [], signal: signal(), responseFormat });
    expect(sent.map((b) => (b.response_format as { type?: string } | undefined)?.type)).toEqual(["json_schema", "json_object", undefined]);
    expect(sent[2].provider).toBeUndefined();
    expect(res).toMatchObject({ text: '{"move":"e4"}', jsonEnforcement: "prompt" });
    await c.chat({ model: "x/y", messages: [], signal: signal(), responseFormat });
    expect(sent[3].response_format).toBeUndefined(); // remembered for this model
  });

  it("steps down when the provider refuses the format after the stream starts", async () => {
    const sent: Record<string, unknown>[] = [];
    const c = new OpenRouterClient(() => "k", async (_u, init) => {
      sent.push(JSON.parse(init.body as string));
      return sent.length === 1
        ? sse([chunk({ error: { message: "response_format json_schema is not supported", metadata: { provider_name: "P" } }, choices: [{ finish_reason: "error" }] })])
        : sse([chunk({ choices: [{ delta: { content: "{}" } }] }), "data: [DONE]\n\n"]);
    });
    const res = await c.chat({ model: "x/z", messages: [], signal: signal(), responseFormat: { name: "n", schema: {} } });
    expect(res.jsonEnforcement).toBe("json_object");
    expect((sent[1].response_format as { type: string }).type).toBe("json_object");
  });

  it("doesn't step down on other errors", async () => {
    const c = new OpenRouterClient(() => "k", async () =>
      new Response(JSON.stringify({ error: { message: "Invalid API key" } }), { status: 401, headers: { "content-type": "application/json" } }),
    );
    await expect(c.chat({ model: "m", messages: [], signal: signal(), responseFormat: { name: "n", schema: {} } })).rejects.toThrow(/Invalid API key/);
  });

  it("requests streaming", async () => {
    let sent: Record<string, unknown> = {};
    const c = new OpenRouterClient(() => "k", async (_u, init) => {
      sent = JSON.parse(init.body as string);
      return sse(["data: [DONE]\n\n"]);
    });
    await c.chat({ model: "m", messages: [], signal: signal() });
    expect(sent.stream).toBe(true);
  });
});

describe("OpenRouter streaming: loop guard", () => {
  it("stops reading a reply that repeats itself and closes the stream", async () => {
    let cancelled = false;
    let sent = 0;
    const enc = new TextEncoder();
    const endless = new ReadableStream({
      pull(ctrl) {
        // A model stuck in a loop: never ends on its own.
        ctrl.enqueue(enc.encode(chunk({ choices: [{ delta: { reasoning: sent++ ? "Q? " : "Is Qxb2 safe? " } }] })));
      },
      cancel() {
        cancelled = true;
      },
    });
    const res = await client(() => new Response(endless, { status: 200, headers: { "content-type": "text/event-stream" } })).chat({
      model: "m",
      messages: [],
      signal: signal(),
    });
    expect(res.cutOff).toMatchObject({ reason: "loop" });
    expect(res.text).toBe("");
    expect(res.reasoning).toMatch(/^Is Qxb2 safe\? (Q\? )+/);
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThan(1000);
  });
});
