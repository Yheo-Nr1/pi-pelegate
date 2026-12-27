import assert from "node:assert/strict";
import test from "node:test";
import type { AgentDefinition, DefinitionFrontmatter } from "../ports/definitions.ts";
import {
  composeFrontmatter,
  DEFINITION_FIELDS,
  type DefinitionField,
} from "./agent-definitions.ts";
import {
  claudeDefinitionProblems,
  claudeInheritedModel,
  claudeLaunchArgs,
} from "./claude-launch-args.ts";
import { definitionLaunchArgs } from "./launch-args.ts";

const OWN = ["await_owner", "notify_owner", "attach_handoff", "whoami"];
const def = (frontmatter: DefinitionFrontmatter, body = "Be brief."): AgentDefinition => ({
  name: "c",
  path: "/c.md",
  origin: "global",
  frontmatter: { name: "c", harness: "claude", ...frontmatter },
  body,
});
const args = (frontmatter: DefinitionFrontmatter, body?: string) =>
  claudeLaunchArgs(def(frontmatter, body), { requiredTools: OWN });
const value = (argv: readonly string[], flag: string) =>
  argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined;
const NO_ARTIFACTS = ["--disallowedTools", "mcp__claude-artifacts"];
const closed = (...tools: string[]) => [
  "--tools",
  tools.join(","),
  ...(tools.length ? ["--allowedTools", tools.join(",")] : []),
  "--permission-mode",
  "dontAsk",
  "--no-chrome",
  ...NO_ARTIFACTS,
];

/** A value for each field: the arguments it becomes, or the refusal. `[]` means no argument is due. */
const OUTCOMES = {
  name: [["c", []]],
  description: [["text", []]],
  enabled: [[true, []]],
  harness: [["claude", []]],
  bodyMode: [["append", []]],
  model: [
    ["haiku", ["--model", "haiku"]],
    ["anthropic/claude-haiku-5-5", ["--model", "claude-haiku-5-5"]],
    ["openai/gpt-5", /field model: "openai\/gpt-5" names the provider "openai".*anthropic\//],
  ],
  thinking: [
    ["high", ["--effort", "high"]],
    ["minimal", /field thinking: "minimal" has no counterpart.*Use low/],
    ["off", /field thinking: "off" has no counterpart/],
    [false, /field thinking: "off" has no counterpart/],
  ],
  systemPromptMode: [
    ["append", []],
    ["replace", []],
  ],
  permission: [
    [{}, []],
    [{ bash: "deny" }, /field permission: not supported.*tools/],
  ],
  tools: [
    [["read", "Bash"], closed("Read", "Bash")],
    [[], closed()],
    [["-bash"], ["--disallowedTools", "Bash,PowerShell,Monitor"]],
    [["+read"], /field tools: "\+read" cannot add a tool.*plain name/],
  ],
  excludeTools: [
    [["edit"], ["--disallowedTools", "Edit,NotebookEdit"]],
    [["Editt"], /field excludeTools: "Editt" is not a tool pelegate knows/],
  ],
  noTools: [
    [true, closed()],
    [false, []],
  ],
  noBuiltinTools: [
    [true, closed()],
    [false, []],
  ],
  approvalTools: [
    [[], []],
    [["bash"], /field approvalTools: not supported with harness claude.*set harness: pi/],
  ],
  skills: [
    [[], []],
    [["x"], /field skills: not supported with harness claude/],
  ],
  noSkills: [
    [true, ["--disable-slash-commands"]],
    [false, []],
  ],
  inheritSkills: [
    [false, ["--disable-slash-commands"]],
    [true, []],
  ],
  extensions: [
    [[], []],
    [["x"], /field extensions: not supported with harness claude/],
  ],
  noExtensions: [
    [false, []],
    [true, /field noExtensions: not supported.*plugins would still load/],
  ],
  agents: [
    [[], []],
    [["scout"], /field agents: not supported.*cannot delegate yet/],
  ],
  inheritGlobalContext: [
    [true, []],
    [false, /field inheritGlobalContext: false is not supported/],
  ],
  inheritAncestorContext: [
    [true, []],
    [false, /field inheritAncestorContext: false is not supported/],
  ],
  inheritProjectContext: [
    [true, []],
    [false, /field inheritProjectContext: false is not supported/],
  ],
} satisfies Record<DefinitionField, [unknown, string[] | RegExp][]>;

test("every definition field is applied or refused for harness claude, by value", () => {
  assert.deepEqual(Object.keys(OUTCOMES).sort(), [...DEFINITION_FIELDS].sort());
  for (const field of DEFINITION_FIELDS)
    for (const [input, expected] of OUTCOMES[field] as [unknown, string[] | RegExp][]) {
      const label = `${field}: ${JSON.stringify(input)}`;
      const problems = claudeDefinitionProblems(def({ [field]: input }), OWN);
      if (expected instanceof RegExp) {
        assert.throws(() => args({ [field]: input }), expected, label);
        assert.equal(problems.length, 1, label);
      } else {
        assert.deepEqual(args({ [field]: input }), expected, label);
        assert.deepEqual(problems, [], label);
      }
    }
});

test("a definition that sets nothing keeps Claude Code's defaults and is not refused", () => {
  assert.deepEqual(args({}), []);
  assert.deepEqual(claudeDefinitionProblems(def({}, ""), OWN), []);
  // Another harness is never judged by these rules.
  assert.deepEqual(claudeDefinitionProblems(def({ harness: "pi", skills: ["x"] }), OWN), []);
});

test("every refused field is reported in one error", () => {
  assert.throws(
    () => args({ skills: ["x"], thinking: "off", tools: ["nope"] }),
    (error: Error) =>
      ["skills", "thinking", "tools"].every((field) => error.message.includes(`field ${field}: `)),
  );
});

test("the body appends to the system prompt, or replaces it in replace mode", () => {
  const bodyPrompt = "Be brief.";
  assert.deepEqual(claudeLaunchArgs(def({}), { bodyPrompt }), [
    "--append-system-prompt",
    bodyPrompt,
  ]);
  assert.deepEqual(claudeLaunchArgs(def({ systemPromptMode: "replace" }), { bodyPrompt }), [
    "--system-prompt",
    bodyPrompt,
  ]);
  assert.throws(() => args({ systemPromptMode: "replace" }, " \n"), /needs a body/);
  // The expanded body decides: a body that only includes an empty file replaces nothing.
  assert.throws(
    () => claudeLaunchArgs(def({ systemPromptMode: "replace" }), { bodyPrompt: "" }),
    /needs a body/,
  );
});

test("pi's tool names and Claude Code's both work, and mean the same tools", () => {
  const expected = "Read,Bash,Edit,Write,Grep,Glob";
  for (const tools of [
    ["read", "bash", "edit", "write", "grep", "find"],
    ["Read", "Bash", "Edit", "Write", "Grep", "Glob"],
  ])
    assert.equal(value(args({ tools }), "--tools"), expected);
});

test("a tool name that cannot be honoured is refused with its own fix", () => {
  const bad: [string, RegExp][] = [
    ["webfetch", /Did you mean WebFetch\?/],
    ["web_search", /not a tool pelegate knows/],
    ["ls", /Use Glob/],
    ["*", /wildcard/],
    ["Bash(git log)", /permission rule.*Claude Code settings/],
    ["mcp__github__search", /no MCP server but its own/],
    ["AskUserQuestion", /waits for a person.*await_owner/],
    ["delegate_agent", /not a tool pelegate knows/],
  ];
  for (const [name, reason] of bad) assert.throws(() => args({ tools: ["read", name] }), reason);
  // Excluding a tool that waits for a person is a real restriction.
  assert.equal(
    value(args({ excludeTools: ["AskUserQuestion"] }), "--disallowedTools"),
    "AskUserQuestion",
  );
});

test("pelegate's own tools: naming one adds nothing, removing one is refused", () => {
  assert.deepEqual(args({ tools: ["read", "notify_owner"] }), closed("Read"));
  assert.deepEqual(args({ tools: ["+notify_owner"] }), []);
  assert.deepEqual(args({ tools: ["mcp__pelegate__notify_owner"] }), closed());
  for (const name of [
    "notify_owner",
    "mcp__pelegate__notify_owner",
    "mcp__pelegate",
    "mcp__pelegate__*",
  ]) {
    assert.throws(() => args({ excludeTools: [name] }), /pelegate's own tool/, name);
    assert.throws(() => args({ tools: [`-${name}`] }), /pelegate's own tool/, name);
  }
  assert.throws(() => args({ excludeTools: ["mcp__*"] }), /wildcard/);
  // The child does not have delegate_agent, so excluding it already holds.
  assert.deepEqual(args({ excludeTools: ["delegate_agent"] }), []);
});

test("exclusions apply to a list, to noTools and to other MCP servers", () => {
  assert.deepEqual(args({ tools: ["read", "bash"], excludeTools: ["bash"] }), closed("Read"));
  assert.deepEqual(args({ noTools: true, tools: ["+read"] }), closed("Read"));
  assert.deepEqual(args({ tools: ["read"], excludeTools: ["Read"] }), closed());
  assert.equal(
    value(args({ excludeTools: ["mcp__github__*"] }), "--disallowedTools"),
    "mcp__github__*",
  );
  assert.throws(
    () => args({ noBuiltinTools: true, tools: ["read"] }),
    /field noBuiltinTools:.*Read/,
  );
});

test("an override that removes a tool never leaves it in place unnoticed", () => {
  const over = (base: DefinitionFrontmatter, override: DefinitionFrontmatter) =>
    args(composeFrontmatter({ harness: "claude", ...base }, override, "c"));
  const base = { tools: ["read", "bash"] };
  assert.deepEqual(over(base, { tools: ["-bash"] }), closed("Read"));
  assert.deepEqual(over(base, { tools: ["- bash"] }), closed("Read"));
  // The other spelling, and a misspelling, are refused instead of ignored.
  assert.throws(() => over(base, { tools: ["-Bash"] }), /grants Bash and removes it with "-Bash"/);
  assert.throws(() => over(base, { tools: ["-bsh"] }), /field tools: "bsh" is not a tool/);
  assert.throws(() => over({}, { tools: ["bash", "-Bash"] }), /grants Bash and removes it/);
  assert.throws(
    () => over({ excludeTools: ["bash"] }, { excludeTools: ["-Bash"] }),
    /matches no entry/,
  );
  // Removing a tool the list does not have already holds, and an empty list stays closed.
  assert.deepEqual(over(base, { tools: ["-WebFetch"] }), closed("Read", "Bash"));
  assert.deepEqual(over({ tools: [] }, { tools: ["-bash"] }), closed());
  assert.throws(() => args({ tools: ["-bash", "bash"] }), /grants Bash and removes it/);
  // pi keeps its rule: an unmatched removal is dropped.
  assert.deepEqual(composeFrontmatter(base, { tools: ["-Bash"] }, "p").tools, ["read", "bash"]);
});

test("the artifacts server goes with the Artifact tool", () => {
  assert.equal(value(args({ tools: ["Artifact"] }), "--disallowedTools"), undefined);
  assert.equal(
    value(args({ excludeTools: ["Artifact"] }), "--disallowedTools"),
    "Artifact,mcp__claude-artifacts",
  );
});

test("a model or thinking level chosen for the assignment is mapped or refused, never dropped", () => {
  const call = (input: { model?: string; thinking?: "low" | "off" }) =>
    claudeLaunchArgs(def({ model: "opus", thinking: "high" }), input);
  assert.deepEqual(call({}), ["--model", "opus", "--effort", "high"]);
  // As for pi, the definition's level belongs to the definition's model.
  assert.deepEqual(call({ model: "anthropic/claude-haiku-5-5" }), ["--model", "claude-haiku-5-5"]);
  assert.deepEqual(call({ thinking: "low" }), ["--model", "opus", "--effort", "low"]);
  assert.throws(() => call({ model: "openai/gpt-5" }), /model requested for agent c:.*"openai"/);
  assert.throws(() => call({ thinking: "off" }), /thinking requested for agent c:.*Use low/);
});

test("model names: one rule for a chosen and an inherited model", () => {
  const good: [string, string][] = [
    ["sonnet[1m]", "sonnet[1m]"],
    ["us.anthropic.claude-haiku-4-5-v1:0", "us.anthropic.claude-haiku-4-5-v1:0"],
    [
      "arn:aws:bedrock:us-east-1:1:inference-profile/x",
      "arn:aws:bedrock:us-east-1:1:inference-profile/x",
    ],
    ["anthropic/claude-opus-5-6", "claude-opus-5-6"],
  ];
  for (const [name, id] of good) {
    assert.deepEqual(args({ model: name }), ["--model", id]);
    assert.equal(claudeInheritedModel(name), id);
  }
  for (const name of [
    "openai/gpt-5",
    "openrouter/anthropic/x",
    "anthropic/",
    "anthropic/a/b",
    "opus:high",
  ]) {
    assert.throws(() => args({ model: name }), /field model:/, name);
    assert.equal(claudeInheritedModel(name), undefined, name);
  }
});

test("definitionLaunchArgs routes harness claude here and leaves pi alone", () => {
  assert.deepEqual(definitionLaunchArgs(def({ tools: ["read"] }), {}), closed("Read"));
  assert.equal(
    value(definitionLaunchArgs(def({ harness: "pi", tools: ["read"] }), {}), "--tools"),
    "read,mcp__",
  );
});
