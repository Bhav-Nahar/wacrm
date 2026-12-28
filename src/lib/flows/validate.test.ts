import { describe, it, expect } from "vitest";
import {
  validateFlowForActivation,
  reachableFromEntry,
  findAutoAdvancingCycles,
  longestAutoAdvancingChain,
} from "./validate";
import { MAX_AUTO_ADVANCING_CHAIN } from "./types";

const validFlow = {
  name: "Welcome",
  trigger_type: "keyword" as const,
  trigger_config: { keywords: ["support"] },
  entry_node_id: "start",
};

const validNodes = [
  { node_key: "start", node_type: "start", config: { next_node_key: "menu" } },
  {
    node_key: "menu",
    node_type: "send_buttons",
    config: {
      text: "How can we help?",
      buttons: [
        { reply_id: "a", title: "A", next_node_key: "ho" },
        { reply_id: "b", title: "B", next_node_key: "ho" },
      ],
    },
  },
  { node_key: "ho", node_type: "handoff", config: {} },
];

describe("validateFlowForActivation — happy path", () => {
  it("produces no issues on a well-formed flow", () => {
    expect(validateFlowForActivation(validFlow, validNodes)).toEqual([]);
  });
});

describe("validateFlowForActivation — flow-level", () => {
  it("flags empty name", () => {
    expect(
      validateFlowForActivation({ ...validFlow, name: "" }, validNodes),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ scope: "flow", field: "name" }),
      ]),
    );
  });

  it("flags whitespace-only name", () => {
    const issues = validateFlowForActivation(
      { ...validFlow, name: "   " },
      validNodes,
    );
    expect(issues.some((i) => i.field === "name")).toBe(true);
  });

  it("flags missing entry_node_id", () => {
    const issues = validateFlowForActivation(
      { ...validFlow, entry_node_id: null },
      validNodes,
    );
    expect(issues.some((i) => i.field === "entry_node_id")).toBe(true);
  });

  it("flags entry_node_id that doesn't exist in nodes", () => {
    const issues = validateFlowForActivation(
      { ...validFlow, entry_node_id: "ghost" },
      validNodes,
    );
    expect(
      issues.some(
        (i) =>
          i.field === "entry_node_id" &&
          i.message.includes('"ghost"'),
      ),
    ).toBe(true);
  });

  it("flags empty node list", () => {
    const issues = validateFlowForActivation(
      { ...validFlow, entry_node_id: null },
      [],
    );
    expect(
      issues.some((i) => i.message.includes("at least one node")),
    ).toBe(true);
  });

  it("flags duplicate node_key", () => {
    const dupes = [
      { node_key: "a", node_type: "start", config: { next_node_key: "b" } },
      { node_key: "a", node_type: "end", config: {} },
      { node_key: "b", node_type: "handoff", config: {} },
    ];
    const issues = validateFlowForActivation(
      { ...validFlow, entry_node_id: "a" },
      dupes,
    );
    expect(
      issues.some(
        (i) =>
          i.message.includes("Duplicate node_key") &&
          i.node_key === "a",
      ),
    ).toBe(true);
  });
});

describe("validateFlowForActivation — trigger", () => {
  it("flags keyword trigger with no keywords", () => {
    const issues = validateFlowForActivation(
      {
        ...validFlow,
        trigger_config: { keywords: [] },
      },
      validNodes,
    );
    expect(
      issues.some(
        (i) =>
          i.scope === "trigger" &&
          i.message.includes("at least one keyword"),
      ),
    ).toBe(true);
  });

  it("flags keyword trigger missing keywords field entirely", () => {
    const issues = validateFlowForActivation(
      { ...validFlow, trigger_config: {} },
      validNodes,
    );
    expect(issues.some((i) => i.scope === "trigger")).toBe(true);
  });

  it("warns when keywords contain blanks", () => {
    const issues = validateFlowForActivation(
      {
        ...validFlow,
        trigger_config: { keywords: ["support", "", " "] },
      },
      validNodes,
    );
    expect(
      issues.some(
        (i) =>
          i.scope === "trigger" &&
          i.severity === "warning" &&
          i.message.includes("blank"),
      ),
    ).toBe(true);
  });

  it("first_inbound_message trigger needs no config", () => {
    const issues = validateFlowForActivation(
      {
        ...validFlow,
        trigger_type: "first_inbound_message",
        trigger_config: {},
      },
      validNodes,
    );
    expect(issues.filter((i) => i.scope === "trigger")).toEqual([]);
  });
});

describe("validateFlowForActivation — nodes", () => {
  it("flags send_buttons without text", () => {
    const nodes = [
      { node_key: "s", node_type: "start", config: { next_node_key: "b" } },
      {
        node_key: "b",
        node_type: "send_buttons",
        config: {
          buttons: [{ reply_id: "x", title: "X", next_node_key: "h" }],
        },
      },
      { node_key: "h", node_type: "handoff", config: {} },
    ];
    const issues = validateFlowForActivation(
      { ...validFlow, entry_node_id: "s" },
      nodes,
    );
    expect(
      issues.some((i) => i.node_key === "b" && i.field === "text"),
    ).toBe(true);
  });

  it("flags send_buttons with zero buttons", () => {
    const nodes = [
      { node_key: "s", node_type: "start", config: { next_node_key: "b" } },
      {
        node_key: "b",
        node_type: "send_buttons",
        config: { text: "Hi", buttons: [] },
      },
      { node_key: "h", node_type: "handoff", config: {} },
    ];
    const issues = validateFlowForActivation(
      { ...validFlow, entry_node_id: "s" },
      nodes,
    );
    expect(
      issues.some(
        (i) =>
          i.node_key === "b" &&
          i.field === "buttons" &&
          i.message.includes("at least one"),
      ),
    ).toBe(true);
  });

  it("flags send_buttons with more than 3 buttons (Meta limit)", () => {
    const nodes = [
      { node_key: "s", node_type: "start", config: { next_node_key: "b" } },
      {
        node_key: "b",
        node_type: "send_buttons",
        config: {
          text: "Hi",
          buttons: [
            { reply_id: "1", title: "1", next_node_key: "h" },
            { reply_id: "2", title: "2", next_node_key: "h" },
            { reply_id: "3", title: "3", next_node_key: "h" },
            { reply_id: "4", title: "4", next_node_key: "h" },
          ],
        },
      },
      { node_key: "h", node_type: "handoff", config: {} },
    ];
    const issues = validateFlowForActivation(
      { ...validFlow, entry_node_id: "s" },
      nodes,
    );
    expect(
      issues.some(
        (i) =>
          i.node_key === "b" &&
          i.field === "buttons" &&
          i.message.includes("at most 3"),
      ),
    ).toBe(true);
  });

  it("flags button title over 20 chars", () => {
    const longTitle = "x".repeat(21);
    const nodes = [
      { node_key: "s", node_type: "start", config: { next_node_key: "b" } },
      {
        node_key: "b",
        node_type: "send_buttons",
        config: {
          text: "Hi",
          buttons: [
            { reply_id: "1", title: longTitle, next_node_key: "h" },
          ],
        },
      },
      { node_key: "h", node_type: "handoff", config: {} },
    ];
    const issues = validateFlowForActivation(
      { ...validFlow, entry_node_id: "s" },
      nodes,
    );
    expect(
      issues.some(
        (i) =>
          i.node_key === "b" &&
          i.field === "buttons.0.title" &&
          i.message.includes("over 20"),
      ),
    ).toBe(true);
  });

  it("flags button pointing at non-existent next node", () => {
    const nodes = [
      { node_key: "s", node_type: "start", config: { next_node_key: "b" } },
      {
        node_key: "b",
        node_type: "send_buttons",
        config: {
          text: "Hi",
          buttons: [
            { reply_id: "1", title: "Go", next_node_key: "ghost" },
          ],
        },
      },
    ];
    const issues = validateFlowForActivation(
      { ...validFlow, entry_node_id: "s" },
      nodes,
    );
    expect(
      issues.some(
        (i) =>
          i.field === "buttons.0.next_node_key" &&
          i.message.includes("ghost"),
      ),
    ).toBe(true);
  });

  it("flags duplicate button reply_ids", () => {
    const nodes = [
      { node_key: "s", node_type: "start", config: { next_node_key: "b" } },
      {
        node_key: "b",
        node_type: "send_buttons",
        config: {
          text: "Hi",
          buttons: [
            { reply_id: "x", title: "X1", next_node_key: "h" },
            { reply_id: "x", title: "X2", next_node_key: "h" },
          ],
        },
      },
      { node_key: "h", node_type: "handoff", config: {} },
    ];
    const issues = validateFlowForActivation(
      { ...validFlow, entry_node_id: "s" },
      nodes,
    );
    expect(
      issues.some((i) => i.message.includes("Duplicate button reply id")),
    ).toBe(true);
  });

  it("flags send_list with more than 10 rows total", () => {
    const eleven = Array.from({ length: 11 }, (_, i) => ({
      reply_id: `r${i}`,
      title: `Row ${i}`,
      next_node_key: "h",
    }));
    const nodes = [
      { node_key: "s", node_type: "start", config: { next_node_key: "l" } },
      {
        node_key: "l",
        node_type: "send_list",
        config: {
          text: "Pick",
          button_label: "Pick",
          sections: [{ rows: eleven }],
        },
      },
      { node_key: "h", node_type: "handoff", config: {} },
    ];
    const issues = validateFlowForActivation(
      { ...validFlow, entry_node_id: "s" },
      nodes,
    );
    expect(
      issues.some(
        (i) =>
          i.node_key === "l" &&
          i.field === "sections" &&
          i.message.includes("at most 10"),
      ),
    ).toBe(true);
  });

  it("flags list row title over 24 chars", () => {
    const longTitle = "x".repeat(25);
    const nodes = [
      { node_key: "s", node_type: "start", config: { next_node_key: "l" } },
      {
        node_key: "l",
        node_type: "send_list",
        config: {
          text: "Pick",
          button_label: "Pick",
          sections: [
            {
              rows: [
                {
                  reply_id: "x",
                  title: longTitle,
                  next_node_key: "h",
                },
              ],
            },
          ],
        },
      },
      { node_key: "h", node_type: "handoff", config: {} },
    ];
    const issues = validateFlowForActivation(
      { ...validFlow, entry_node_id: "s" },
      nodes,
    );
    expect(
      issues.some((i) => i.message.includes("exceeds 24 chars")),
    ).toBe(true);
  });

  it("warns about unreachable nodes", () => {
    const nodes = [
      { node_key: "s", node_type: "start", config: { next_node_key: "h" } },
      { node_key: "h", node_type: "handoff", config: {} },
      // Orphaned — nothing points at it.
      { node_key: "orphan", node_type: "end", config: {} },
    ];
    const issues = validateFlowForActivation(
      { ...validFlow, entry_node_id: "s" },
      nodes,
    );
    expect(
      issues.some(
        (i) =>
          i.node_key === "orphan" &&
          i.severity === "warning" &&
          i.message.includes("unreachable"),
      ),
    ).toBe(true);
  });

  it("doesn't crash on unknown node_type — flags it", () => {
    const nodes = [
      { node_key: "s", node_type: "wibble", config: {} },
    ];
    const issues = validateFlowForActivation(
      { ...validFlow, entry_node_id: "s" },
      nodes,
    );
    expect(
      issues.some((i) => i.message.includes("Unknown node type")),
    ).toBe(true);
  });
});

describe("validateFlowForActivation — send_media", () => {
  const baseFlow = { ...validFlow, entry_node_id: "s" };
  const nodesWith = (mediaConfig: Record<string, unknown>) => [
    { node_key: "s", node_type: "start", config: { next_node_key: "m" } },
    { node_key: "m", node_type: "send_media", config: mediaConfig },
    { node_key: "h", node_type: "handoff", config: {} },
  ];

  it("passes on a fully-populated send_media node", () => {
    const issues = validateFlowForActivation(
      baseFlow,
      nodesWith({
        media_type: "document",
        media_url: "https://cdn.example/invoice.pdf",
        caption: "Your invoice",
        filename: "invoice.pdf",
        next_node_key: "h",
      }),
    );
    expect(issues).toEqual([]);
  });

  it("flags missing media_url", () => {
    const issues = validateFlowForActivation(
      baseFlow,
      nodesWith({
        media_type: "image",
        media_url: "",
        next_node_key: "h",
      }),
    );
    expect(
      issues.some((i) => i.node_key === "m" && i.field === "media_url"),
    ).toBe(true);
  });

  it("flags missing media_type", () => {
    const issues = validateFlowForActivation(
      baseFlow,
      nodesWith({
        media_url: "https://cdn.example/x.png",
        next_node_key: "h",
      }),
    );
    expect(
      issues.some((i) => i.node_key === "m" && i.field === "media_type"),
    ).toBe(true);
  });

  it("flags next_node_key pointing at a non-existent node", () => {
    const issues = validateFlowForActivation(
      baseFlow,
      nodesWith({
        media_type: "image",
        media_url: "https://cdn.example/x.png",
        next_node_key: "ghost",
      }),
    );
    expect(
      issues.some(
        (i) =>
          i.node_key === "m" &&
          i.field === "next_node_key" &&
          i.message.includes("ghost"),
      ),
    ).toBe(true);
  });

  it("flags caption exceeding 1024 chars", () => {
    const issues = validateFlowForActivation(
      baseFlow,
      nodesWith({
        media_type: "image",
        media_url: "https://cdn.example/x.png",
        caption: "x".repeat(1025),
        next_node_key: "h",
      }),
    );
    expect(
      issues.some((i) => i.node_key === "m" && i.field === "caption"),
    ).toBe(true);
  });

  it("contributes its next_node_key to reachability", () => {
    const set = reachableFromEntry(
      "s",
      nodesWith({
        media_type: "image",
        media_url: "https://cdn.example/x.png",
        next_node_key: "h",
      }),
    );
    expect(set).toEqual(new Set(["s", "m", "h"]));
  });
});

describe("reachableFromEntry", () => {
  it("walks the graph from the entry", () => {
    const set = reachableFromEntry("start", validNodes);
    expect(set.has("start")).toBe(true);
    expect(set.has("menu")).toBe(true);
    expect(set.has("ho")).toBe(true);
  });

  it("returns the entry alone when no edges lead out", () => {
    const set = reachableFromEntry("only", [
      { node_key: "only", node_type: "handoff", config: {} },
    ]);
    expect(set).toEqual(new Set(["only"]));
  });

  it("survives a cycle (visited guard)", () => {
    const nodes = [
      { node_key: "a", node_type: "start", config: { next_node_key: "b" } },
      {
        node_key: "b",
        node_type: "send_buttons",
        config: {
          text: "Loop",
          buttons: [{ reply_id: "x", title: "Back", next_node_key: "a" }],
        },
      },
    ];
    const set = reachableFromEntry("a", nodes);
    expect(set).toEqual(new Set(["a", "b"]));
  });
});

// ============================================================
// send_form — native WhatsApp Flow node
// ============================================================

const formFlow = {
  name: "Quote",
  trigger_type: "keyword" as const,
  trigger_config: { keywords: ["quote"] },
  entry_node_id: "start",
};

function formNodes(config: Record<string, unknown>) {
  return [
    { node_key: "start", node_type: "start", config: { next_node_key: "f" } },
    { node_key: "f", node_type: "send_form", config },
    { node_key: "done", node_type: "end", config: {} },
  ];
}

const validFormConfig = {
  body_text: "Tap below for a quote",
  meta_flow_id: "1234567890123456",
  cta_label: "Start",
  screen_id: "WELCOME",
  next_node_key: "done",
};

function fieldsFlagged(config: Record<string, unknown>): string[] {
  return validateFlowForActivation(formFlow, formNodes(config))
    .filter((i) => i.node_key === "f")
    .map((i) => i.field ?? "");
}

describe("validateFlowForActivation — send_form", () => {
  it("accepts a fully configured form node", () => {
    expect(fieldsFlagged(validFormConfig)).toEqual([]);
  });

  it("flags a missing Flow id", () => {
    expect(fieldsFlagged({ ...validFormConfig, meta_flow_id: "" })).toContain(
      "meta_flow_id",
    );
  });

  it("flags a missing entry screen", () => {
    expect(fieldsFlagged({ ...validFormConfig, screen_id: "  " })).toContain(
      "screen_id",
    );
  });

  it("flags a missing body", () => {
    expect(fieldsFlagged({ ...validFormConfig, body_text: "" })).toContain(
      "body_text",
    );
  });

  it("flags a CTA label past Meta's 20-char button limit", () => {
    expect(
      fieldsFlagged({ ...validFormConfig, cta_label: "x".repeat(21) }),
    ).toContain("cta_label");
  });

  it("flags a var_prefix that would not survive interpolation", () => {
    expect(
      fieldsFlagged({ ...validFormConfig, var_prefix: "2-bad" }),
    ).toContain("var_prefix");
  });

  it("accepts a well-formed var_prefix", () => {
    expect(fieldsFlagged({ ...validFormConfig, var_prefix: "quote_" })).toEqual(
      [],
    );
  });

  it("flags a next node that does not exist", () => {
    expect(
      fieldsFlagged({ ...validFormConfig, next_node_key: "ghost" }),
    ).toContain("next_node_key");
  });

  it("treats the form's next_node_key as a real edge for reachability", () => {
    // Without send_form in outgoingEdges, "done" would look orphaned.
    expect(reachableFromEntry("start", formNodes(validFormConfig))).toContain(
      "done",
    );
  });
});

// ============================================================
// send_form — forms authored inside wacrm
// ============================================================

import { formFieldsSignature, type FormField } from "@/lib/whatsapp/flow-json";

const GEN_FIELDS: FormField[] = [
  { name: "full_name", label: "Your name", type: "text", required: true },
  { name: "email", label: "Email", type: "email", required: true },
];

function generatedFormConfig(over: Record<string, unknown> = {}) {
  return {
    body_text: "Tap below",
    meta_flow_id: "1234567890123456",
    cta_label: "Open form",
    screen_id: "FORM",
    next_node_key: "done",
    form_fields: GEN_FIELDS,
    submit_label: "Submit",
    // Matching signature = published and up to date.
    published_signature: formFieldsSignature(GEN_FIELDS, "Submit", undefined),
    ...over,
  };
}

describe("validateFlowForActivation — generated send_form", () => {
  it("accepts a published, up-to-date generated form", () => {
    expect(fieldsFlagged(generatedFormConfig())).toEqual([]);
  });

  it("blocks activation when the fields changed since publishing", () => {
    // The dangerous case: meta_flow_id still points at the OLD Flow, so
    // customers would be sent a form the author no longer sees.
    const edited = [...GEN_FIELDS, { name: "budget", label: "Budget", type: "text" as const }];
    const flagged = fieldsFlagged(generatedFormConfig({ form_fields: edited }));
    expect(flagged).toContain("form_fields");
  });

  it("blocks activation when the form was never published", () => {
    const flagged = fieldsFlagged(
      generatedFormConfig({ published_signature: undefined }),
    );
    expect(flagged).toContain("form_fields");
  });

  it("surfaces field-shape problems, not just the publish state", () => {
    const bad = [{ name: "not a name", label: "X", type: "text" as const }];
    const flagged = fieldsFlagged(
      generatedFormConfig({
        form_fields: bad,
        published_signature: formFieldsSignature(bad, "Submit", undefined),
      }),
    );
    expect(flagged).toContain("form_fields");
  });

  it("leaves a hand-pasted form alone — no form_fields means nothing to publish", () => {
    // The original path: an ID copied from Meta's Flow Builder, whose
    // real field list we cannot see.
    expect(
      fieldsFlagged({
        body_text: "Tap below",
        meta_flow_id: "1234567890123456",
        cta_label: "Open form",
        screen_id: "WELCOME",
        next_node_key: "done",
      }),
    ).toEqual([]);
  });

  it("still requires a Flow id when there are no fields either", () => {
    expect(
      fieldsFlagged({
        body_text: "Tap below",
        meta_flow_id: "",
        cta_label: "Open form",
        screen_id: "WELCOME",
        next_node_key: "done",
      }),
    ).toContain("meta_flow_id");
  });
});

describe("auto-advancing cycles", () => {
  const loopNodes = [
    { node_key: "start", node_type: "start", config: { next_node_key: "hello" } },
    {
      node_key: "hello",
      node_type: "send_message",
      config: { text: "Hi", next_node_key: "check" },
    },
    {
      node_key: "check",
      node_type: "condition",
      config: {
        subject: "var",
        subject_key: "x",
        operator: "present",
        true_next: "hello",
        false_next: "done",
      },
    },
    { node_key: "done", node_type: "end", config: {} },
  ];

  it("rejects a loop made only of auto-advancing nodes", () => {
    const issues = validateFlowForActivation(validFlow, loopNodes);
    const cycle = issues.filter((i) => i.message.includes("hello, check"));
    expect(cycle).toHaveLength(1);
    expect(cycle[0]).toMatchObject({
      severity: "error",
      scope: "node",
      node_key: "hello",
    });
  });

  it("rejects a self-looping node", () => {
    expect(
      findAutoAdvancingCycles([
        {
          node_key: "spam",
          node_type: "send_message",
          config: { text: "x", next_node_key: "spam" },
        },
      ]),
    ).toEqual([["spam"]]);
  });

  it("accepts a loop that passes through a node waiting for input", () => {
    const nodes = [
      { node_key: "start", node_type: "start", config: { next_node_key: "menu" } },
      {
        node_key: "menu",
        node_type: "send_buttons",
        config: {
          text: "Pick",
          buttons: [
            { reply_id: "again", title: "Again", next_node_key: "info" },
            { reply_id: "stop", title: "Stop", next_node_key: "done" },
          ],
        },
      },
      {
        node_key: "info",
        node_type: "send_message",
        config: { text: "Info", next_node_key: "menu" },
      },
      { node_key: "done", node_type: "end", config: {} },
    ];
    expect(findAutoAdvancingCycles(nodes)).toEqual([]);
    expect(validateFlowForActivation(validFlow, nodes)).toEqual([]);
  });

  it("finds no cycle in the well-formed flow", () => {
    expect(findAutoAdvancingCycles(validNodes)).toEqual([]);
  });
});

describe("auto-advancing chain length", () => {
  function linearFlow(messageCount: number) {
    const nodes: { node_key: string; node_type: string; config: Record<string, unknown> }[] = [
      { node_key: "start", node_type: "start", config: { next_node_key: "m0" } },
    ];
    for (let i = 0; i < messageCount; i += 1) {
      nodes.push({
        node_key: `m${i}`,
        node_type: "send_message",
        config: { text: `Step ${i}`, next_node_key: i + 1 < messageCount ? `m${i + 1}` : "done" },
      });
    }
    nodes.push({ node_key: "done", node_type: "end", config: {} });
    return nodes;
  }
  const flow = { ...validFlow, entry_node_id: "start" };

  it("measures the longest run of nodes that do not wait for the customer", () => {
    expect(longestAutoAdvancingChain(linearFlow(3))).toEqual({ start: "start", length: 4 });
    expect(longestAutoAdvancingChain(validNodes)).toEqual({ start: "start", length: 1 });
  });

  it("accepts the longest chain the engine can run in one advance", () => {
    const issues = validateFlowForActivation(flow, linearFlow(MAX_AUTO_ADVANCING_CHAIN - 1));
    expect(issues.filter((i) => i.severity === "error")).toEqual([]);
  });

  it("rejects a chain longer than the engine can run in one advance", () => {
    const issues = validateFlowForActivation(flow, linearFlow(MAX_AUTO_ADVANCING_CHAIN));
    expect(issues).toEqual([
      expect.objectContaining({
        severity: "error",
        scope: "node",
        node_key: "start",
        message: expect.stringContaining(String(MAX_AUTO_ADVANCING_CHAIN + 1)),
      }),
    ]);
  });
});
