import { describe, expect, test } from "vitest"
import { formatWireValue, parseWirePrompt } from "./run-diagnostics"

describe("provider wire prompt parser", () => {
  test("reads OpenAI Responses input in exact order", () => {
    const result = parseWirePrompt(
      JSON.stringify({
        model: "gpt-5",
        input: [
          { role: "system", content: "Built-in\nGlobal\nTopic" },
          { role: "user", content: [{ type: "input_text", text: "Question" }] },
          { type: "function_call", call_id: "call-1", name: "search_web", arguments: '{"query":"Magi"}' },
          { type: "function_call_output", call_id: "call-1", output: '{"results":[]}' },
        ],
        tools: [{ type: "function", name: "search_web", description: "Search", parameters: { type: "object" } }],
        stream: true,
      }),
      "openai-responses",
    )
    expect(result).toMatchObject({
      status: "complete",
      view: {
        entries: [
          { kind: "system", text: "Built-in\nGlobal\nTopic" },
          { kind: "user", text: "Question" },
          { kind: "tool-call", label: "Tool call · search_web", text: '{"query":"Magi"}' },
          { kind: "tool-result", text: '{"results":[]}' },
        ],
        tools: [{ name: "search_web", description: "Search", schema: { type: "object" } }],
        options: { model: "gpt-5", stream: true },
      },
    })
  })

  test("reads OpenAI Chat roles, reasoning and tools", () => {
    const result = parseWirePrompt(
      JSON.stringify({
        model: "chat-model",
        messages: [
          { role: "system", content: "System" },
          { role: "user", content: "Question" },
          {
            role: "assistant",
            content: null,
            reasoning_content: "Think",
            tool_calls: [{ type: "function", function: { name: "lookup", arguments: "{}" } }],
          },
          { role: "tool", tool_call_id: "call", content: "Result" },
        ],
      }),
      "openai-chat",
    )
    expect(result.status).toBe("complete")
    if (result.status !== "complete") return
    expect(result.view.entries.map(({ kind, text }) => [kind, text])).toEqual([
      ["system", "System"],
      ["user", "Question"],
      ["reasoning", "Think"],
      ["tool-call", "{}"],
      ["tool-result", "Result"],
    ])
  })

  test("reads Anthropic system, messages and tool blocks", () => {
    const result = parseWirePrompt(
      JSON.stringify({
        model: "claude",
        system: [{ type: "text", text: "System" }],
        messages: [
          { role: "user", content: [{ type: "text", text: "Question" }] },
          { role: "assistant", content: [{ type: "tool_use", id: "tool", name: "lookup", input: { id: 1 } }] },
          {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: "tool", content: "Result" }],
          },
        ],
        tools: [{ name: "lookup", description: "Lookup", input_schema: { type: "object" } }],
      }),
      "anthropic-messages",
    )
    expect(result).toMatchObject({
      status: "complete",
      view: {
        entries: [
          { kind: "system", text: "System" },
          { kind: "user", text: "Question" },
          { kind: "tool-call", data: { id: 1 } },
          { kind: "tool-result", text: "Result" },
        ],
        tools: [{ name: "lookup", schema: { type: "object" } }],
      },
    })
  })

  test("reads Gemini system, contents and function exchanges", () => {
    const result = parseWirePrompt(
      JSON.stringify({
        systemInstruction: { parts: [{ text: "System" }] },
        contents: [
          { role: "user", parts: [{ text: "Question" }] },
          { role: "model", parts: [{ functionCall: { name: "lookup", args: { id: 1 } } }] },
          {
            role: "user",
            parts: [{ functionResponse: { name: "lookup", response: { name: "lookup", content: "Result" } } }],
          },
        ],
        generationConfig: { maxOutputTokens: 100 },
      }),
      "gemini",
    )
    expect(result).toMatchObject({
      status: "complete",
      view: {
        entries: [
          { kind: "system", text: "System" },
          { kind: "user", text: "Question" },
          { kind: "tool-call", data: { id: 1 } },
          { kind: "tool-result", data: { name: "lookup", content: "Result" } },
        ],
        options: { generationConfig: { maxOutputTokens: 100 } },
      },
    })
  })

  test("summarizes embedded media without copying base64 into the transcript", () => {
    const result = parseWirePrompt(
      JSON.stringify({
        input: [
          {
            role: "user",
            content: [{ type: "input_image", image_url: "data:image/png;base64,AAAA" }],
          },
        ],
      }),
      "openai-responses",
    )
    expect(result).toMatchObject({
      status: "complete",
      view: { entries: [{ kind: "media", note: "image/png · 4 encoded characters" }] },
    })
    expect(JSON.stringify(result)).not.toContain("AAAA")
  })

  test("rejects malformed and unsupported captures without reconstruction", () => {
    expect(parseWirePrompt("not-json", "openai-responses").status).toBe("invalid")
    expect(parseWirePrompt('{"model":"unknown"}', "unknown").status).toBe("unsupported")
  })

  test("keeps opaque and encoded values out of readable JSON", () => {
    expect(
      formatWireValue({
        encrypted_content: "opaque-value",
        image: "data:image/png;base64,AAAA",
        text: "Readable",
      }),
    ).toBe(`{
  "encrypted_content": "[opaque provider state · 12 characters]",
  "image": "[embedded image/png · 4 encoded characters]",
  "text": "Readable"
}`)
  })
})
