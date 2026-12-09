---
description: Checklist for auditing an unusual or multi-step action beyond the policy_check rules, such as mixed data classes or chained delegations.
---

# Policy audit checklist

Run `policy_check` first. Then walk this list; each "yes" can raise the verdict, never lower it.

1. **Hidden data.** Could the result reveal personal data even if the inputs look aggregate? Small groups (fewer than 10 people) re-identify easily. If yes, treat the data as `personal`.
2. **Purpose drift.** Is the destination using the data for something other than the stated purpose? If yes, raise to `review`.
3. **Chained delegation.** Will the receiving agent pass the task on? External A2A peers may delegate further. If the message doesn't forbid it, add the control "Ask the peer not to delegate further."
4. **Irreversibility.** Does the action send, publish, pay, or delete? Irreversible actions with any finding above `low` need human approval.
5. **Credentials and secrets.** Any token, key, password, or connection string in the payload is an automatic `deny`.
6. **Jurisdiction.** Does personal data cross a region boundary? If you can't tell, add the control "Confirm the peer's data residency."

Report which checklist items changed the verdict, by number, alongside the tool's findings.
