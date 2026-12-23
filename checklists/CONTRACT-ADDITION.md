# The API contract has something new

The workflow Contract sync reads the published contract once a day. When it only adds something, it opens the pull request
"chore: take the contract X.Y.Z" with the list of what is new. Its CI is red where the kit has to follow: that is the work.

## In the kit, one pull request

- [ ] Cut the branch from `contract-sync`. Never push to `contract-sync` itself, the next run writes it again.
- [ ] Each new operation: a row in `interface/interface.json` with its name in **every** language, or a row in
      `interface/left-out.json` with the reason. A name is decided here, once, and can never be taken back.
- [ ] Each new field, type and list value: `interface/models.json`.
- [ ] Each new field has a value in the full fixture of its type; each new event type is in `webhook/vectors.json`.
- [ ] Each new op has a case, with `since` set to the next version of the kit.
- [ ] An error code with a behavior of its own has a case.
- [ ] `node checks/lint.mjs`, `node checks/coverage.mjs` and `node --test` pass.
- [ ] `drivers/typescript/differences.json` names the new cases that the TypeScript SDK does not pass yet.
- [ ] The title starts with `feat:`: new cases and names are a minor release of the kit. `test:` or `chore:` would release nothing.
- [ ] Release the kit ([`RELEASE.md`](RELEASE.md)).

## In each SDK

- [ ] The workflow Kit bump opens "chore: bump the kit to X.Y.Z" within a day, or at once when it is started by hand.
- [ ] Green: merge it. Red: cut a branch from `kit-bump`, build what is missing, open a pull request of its own.
- [ ] An op that has to wait is `left_out` in `coverage.json` with its reason. The kit prints it on every run.

An SDK that has not followed yet goes on working: it keeps fields it does not know in `extra`, and `request` reaches every operation.

## When Contract sync is red

- **"Not an addition"**: the contract takes something away or changes it. Nothing is opened. Ask the people who changed it: a released
  SDK cannot be changed any more. When they are sure that no released client can trip over it, a maintainer takes the contract by
  hand and quotes the line, once for each:
  ```bash
  node tools/take-contract.mjs <file> --commit <commit of beepy-cli> --accept "<the line>"
  ```
- **"unsupported …" with a line number**: the file is written in a form of YAML that `checks/lib/yaml.mjs` does not read. It stops there
  because half a contract would be worse than none.
