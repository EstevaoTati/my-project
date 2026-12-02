---
description: Run the 242Konnect administrator agent now and report what it decided
---

Run the `konnect-admin` agent (`.claude/agents/konnect-admin.md`) once, now,
on the production project, following its instructions exactly: read the queue,
decide, record the run, and give the founder its report in French.

If the founder added an instruction after the command (for example « confirme
la proposition 12 », « rejette la 12 », « réactive le compte de … »), carry
out that instruction first, as the founder, then run the queue. « classe
l'incident 7 » is `admin_incident_update(7, 'resolved', '<the founder's
reason>')`; « lève la pause 3 » is `admin_lift_restriction(3, '<reason>')`.

$ARGUMENTS
