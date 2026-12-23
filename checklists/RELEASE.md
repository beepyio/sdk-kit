# A release

The same steps for the kit and every SDK. For PHP and Go the tag is the release and can never be taken back, so in every repository
the tag is made last, in the one job that waits for a person.

`node tools/release-all.mjs` shows where every repository stands. It only reads.

## Before the Release PR is merged

- [ ] Every code change came as a person's pull request and was merged with green CI.
- [ ] The Release PR "chore: release X.Y.Z" has a green CI run on its last commit. The job "Start CI on the pull request" starts it; look
      in the Actions tab under CI, on the branch `release-please--…`. No run there: close and reopen the pull request once.
- [ ] The version is right: a new method or a new case is a minor version, a fix is a patch.
- [ ] The changelog says what a user will notice.
- [ ] An op that is left out is left out on purpose.

## Merge, look, approve

1. Merge the Release PR. That starts the workflow Release.
2. The job Release gate stops the run when something is missing, and says what.
3. CI and the package are green on this exact commit.
4. Review deployments → `release` → Approve. The job Publish then does, in this order: the live check, the registry, the tag and
   the GitHub Release, and the check that anyone can install the version.

To try it without publishing anything, start Release by hand on any branch.

## When it breaks off

| Where | What to do |
|---|---|
| Release gate, CI or the package | nothing is public. A setting or a machine was wrong: put it right, "Re-run failed jobs". The code was wrong: see below |
| Live check | nothing is public. The text names the call and the code |
| Registry | look at the registry first: is the version there? "Re-run failed jobs" when it is not |
| After the tag | the version is out. "Re-run failed jobs" finishes the rest |

- Use **"Re-run failed jobs"**, never "Re-run all jobs": after the tag the gate rightly refuses a second release of a version.
- **A merged Release PR whose code is wrong**, without a tag: fix the code, then take the label `autorelease: pending` off that Release PR.
  As long as it is there, release-please waits for the tag and opens no other. The next Release PR has the version after it; the number
  of the one that broke off is skipped.
- **A bad version that is out:** publish a patch version. Never move or delete a tag. PyPI: yank it. crates.io: `cargo yank`. Go: `retract`
  in `go.mod`.

## The live check

Ten calls to the real API through the SDK's own driver: `key.get`, `channels.list`, `posts.create`, `posts.get`, `posts.list`,
`posts.resolve`, `asks.create_and_wait`, `runs.start`, `runs.update`, `runs.end`. It catches what a mock cannot see, such as TLS. The kit
itself has none: it makes no calls.

- **The key** is the secret `BEEPY_SMOKE_KEY` of the environment `release`. It is a test key (`bpy_test_…`), reaches exactly one channel,
  has the permissions `posts:write`, `asks:write`, `channels:read` and `own:read`, and its workspace has a plan with asks.
- A test key delivers nothing: nobody gets a push, no webhook is sent, and no plan quota is used. It has a daily limit of its own.
  What it creates is deleted after 24 hours.
- **It stops the release** when the secret is missing, when the key is no test key (then without a single call), when the API does not
  call it a test key, and at the first call that is not as expected.
- **It prints** the name of each call, and of an error its type, status, code and request ID. Never the key, and no name or text of an answer:
  the log of a public repository is public.
