# Helper: Decisioner

For a decision, ask each delegate for a confidence score out of 10. Count each full review pass as one round. A fresh review after fixes starts a new round.

Iterate until both delegates agree or you reach the round limit. Then make the decision.

If the work ends in a pull request, put the results in the PR description. Put this section before the model and harness line at the end:

```markdown
## Decisioner helper

Rounds: 2

Final decision: Use Postgres advisory locks

| Option                  | Claude Opus | GPT Sol |
| ----------------------- | ----------- | ------- |
| Postgres advisory locks | 8/10        | 9/10    |
| Redis lock              | 5/10        | 4/10    |
```
