// Harness Relay's gate for Pi: a Pi extension (plain ES module, no imports) that stops every tool call
// and asks Harness Relay over Pi's RPC before it runs. Loaded by src/server/agents/pi.ts, by its
// absolute path in Harness Relay's own folder (never from the agent's home, which a run may write):
// `pi --mode rpc --no-extensions -e <this file>`. See docs/open-agents.md, "Pi".
//
// - Each call becomes an `input` dialog: Pi sends `{"type":"extension_ui_request","method":"input",
//   "title":"harness-relay:tool_call","placeholder":"<JSON {toolCallId,toolName,input,parentToolCallId?}>"}`
//   and Harness Relay answers `{"type":"extension_ui_response","id":…,"value":"<JSON {allow, reason?}>"}`.
// - It fails closed: no client to ask, a cancelled dialog (the turn was stopped), an answer that is not
//   `{"allow":true}` or anything that throws blocks the call, with a reason the model sees.
// - MCP tools go through the same `tool_call` event, so they are asked about too.
// - It registers the command `harness-relay-gate`, which Harness Relay looks for (`get_commands`)
//   before it sends a prompt: a run where the gate did not load does not start.
// - It registers the tool `update_plan`, the agent's plan as a checklist, which Harness Relay shows as
//   the reply's plan (Pi has no to-do tool of its own): it does nothing but answer, so it is never asked
//   about. The gate is loaded in every run for it; with full access and no before hooks
//   (`HARNESS_RELAY_PI_UNGATED=1` in Pi's environment) it asks about no call.
// - With after hooks in the turn (`HARNESS_RELAY_PI_AFTER=1` in Pi's environment: the team's, or
//   Context workspace's capture of long output), each call's result is shown too, gated or not, as an
//   `input` dialog titled `harness-relay:tool_result` with `{toolCallId,toolName,input,isError,output}`
//   (the output's last `HARNESS_RELAY_PI_RESULT_MAX` characters, 16000 when unset). An answer
//   `{"replace":"…"}` takes the place of the result's text, and `{"text":"…"}` is added after it.
//   Anything else, a cancelled dialog or an error, leaves the result as it was.

const TITLE = 'harness-relay:tool_call';
/** The plan tool's name (`PI_PLAN_TOOL` in pi.ts). */
const PLAN_TOOL = 'update_plan';
const RESULT_TITLE = 'harness-relay:tool_result';
/** The most of a result's text shown to Harness Relay: its end. */
const RESULT_MAX = (() => {
  const n = Number(process.env.HARNESS_RELAY_PI_RESULT_MAX);
  return Number.isInteger(n) && n > 0 ? n : 16000;
})();

export default function harnessRelayGate(pi) {
  pi.registerCommand('harness-relay-gate', {
    description: 'Harness Relay asks about every tool call before it runs (loaded by Harness Relay).',
    handler: async () => undefined,
  });

  // Plain JSON Schema: Pi checks tool arguments as JSON Schema, whatever built it (its docs, 1.5.1).
  pi.registerTool({
    name: PLAN_TOOL,
    label: 'Update plan',
    description:
      'Keep your plan for a task of several steps as a short checklist the user sees beside your reply. ' +
      'Send the whole list each time, with each step pending, in_progress (one at a time) or completed.',
    parameters: {
      type: 'object',
      properties: {
        plan: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              step: { type: 'string' },
              status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
            },
            required: ['step', 'status'],
          },
        },
      },
      required: ['plan'],
    },
    async execute(_toolCallId, params) {
      const plan = Array.isArray(params && params.plan) ? params.plan : [];
      return { content: [{ type: 'text', text: 'Plan updated.' }], details: { plan } };
    },
  });

  if (process.env.HARNESS_RELAY_PI_UNGATED !== '1') pi.on('tool_call', gate);
  if (process.env.HARNESS_RELAY_PI_AFTER === '1') pi.on('tool_result', shown);

  async function gate(event, ctx) {
    // The plan tool only answers: nothing to ask about.
    if (event.toolName === PLAN_TOOL) return undefined;
    if (!ctx.hasUI) return { block: true, reason: 'Not run: Harness Relay could not be asked about this tool call.' };
    const request = { toolCallId: event.toolCallId, toolName: event.toolName, input: event.input };
    if (event.parentToolCallId) request.parentToolCallId = event.parentToolCallId;
    let raw;
    try {
      raw = await ctx.ui.input(TITLE, JSON.stringify(request), { signal: ctx.signal });
    } catch (err) {
      return { block: true, reason: `Not run: asking Harness Relay failed (${err && err.message ? err.message : String(err)}).` };
    }
    let answer;
    try {
      answer = JSON.parse(typeof raw === 'string' ? raw : '');
    } catch {
      return { block: true, reason: 'Not run: the turn was stopped before Harness Relay answered.' };
    }
    if (answer && answer.allow === true) return undefined;
    const reason =
      answer && typeof answer.reason === 'string' && answer.reason.trim()
        ? answer.reason.trim()
        : 'Not run: Harness Relay refused this tool call.';
    return { block: true, reason };
  }

  async function shown(event, ctx) {
    if (!ctx.hasUI) return undefined;
    const content = Array.isArray(event.content) ? event.content : [];
    const output = content
      .filter((c) => c && c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text)
      .join('\n')
      .slice(-RESULT_MAX);
    const request = { toolCallId: event.toolCallId, toolName: event.toolName, input: event.input, isError: Boolean(event.isError), output };
    let answer;
    try {
      answer = JSON.parse(await ctx.ui.input(RESULT_TITLE, JSON.stringify(request), { signal: ctx.signal }));
    } catch {
      return undefined;
    }
    if (!answer || typeof answer !== 'object') return undefined;
    const replace = typeof answer.replace === 'string' && answer.replace ? answer.replace : undefined;
    const added = typeof answer.text === 'string' && answer.text.trim() ? answer.text : undefined;
    if (!replace && !added) return undefined;
    // Replaced: its text goes, what else it held (an image) stays.
    const kept = replace ? [...content.filter((c) => !(c && c.type === 'text')), { type: 'text', text: replace }] : content;
    return { content: added ? [...kept, { type: 'text', text: added }] : kept };
  }
}
