# Iterating with patch

Don't resend or rewrite a whole spec for a small change. Send RFC 6902
operations to `patch`.

1. Give each block you may edit an `id` when you first write the spec.
2. Address it as `/blocks/@<id>`, at any depth:
   `[{"op":"replace","path":"/blocks/@revenue/title","value":"Revenue, FY26"}]`.
   Append a block with `{"op":"add","path":"/blocks/-","value":{...}}`.
3. The reply carries a `hash`. Pass it as the base hash of the next patch, so
   a spec that changed in between is refused instead of overwritten.
4. Operations apply in order, all or nothing. On `SPEC_PATCH_ERROR` the message
   names the path that is missing or the ids that exist. On
   `SPEC_PATCH_CONFLICT`, read the spec again and reapply only your change.
5. Check `diagnostics` and `errors` in the reply, then compile again.

Patching a file keeps its comments and returns no spec; a patch that would
raise the error count is not written (`written: false`). Use the
stable-ids option before inserting, moving, copying or deleting blocks that
you address by position.
