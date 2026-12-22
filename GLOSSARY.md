# Adaptive Thinking

Plugin for OpenCode that lets the active model dynamically adjust its reasoning effort within a session and turn.

## Language

**Variant**:
A provider-defined reasoning configuration on a model (`Model.Variant`, identified by its `id`, such as `low`, `medium`, or `high`).
_Avoid_: effort level (in internal domain/code; retain `level` only on the external tool argument for continuity), thinking level, depth

**Turn Override**:
A non-persisted **Variant** selection (`persist: false`) that applies only to subsequent model requests in the current turn and clears when the session goes idle.
_Avoid_: temporary variant, temporary reset

**Session Selection**:
A persisted **Variant** selection (`persist: true`) written onto the session via OpenCode so it carries across turns.
_Avoid_: persisted variant

**Guidance**:
The text block injected into the model's system prompt describing the active **Variant**, valid **Variants**, and how to invoke the reasoning tool.
_Avoid_: adaptive prompt, system prompt (reserve "system prompt" for the full host `SystemPart[]`)
