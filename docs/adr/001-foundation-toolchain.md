# ADR-001: Use the NestJS 11 CLI foundation with npm

- Status: Accepted
- Date: 2026-11-26

## Context

The repository initially contained a README and agent instructions, with no
package manifest or lockfile. The available runtime was Node.js 22.15.0 with npm
10.9.2. Phase 1 requires the official Nest CLI, TypeScript, ESLint, Prettier and
Jest, preserving standard compiler/testing settings where possible.

## Considered alternatives

- NestJS 11 CLI: compatible with this runtime and the requested scaffold tools.
- The newer NestJS 12 CLI: requires a newer Node.js release for scaffolding and
  changes tooling defaults; adopting it would expand the initialization task.
- Hand-written scaffolding: does not meet the request to start from the official
  CLI and introduces unnecessary configuration choices.

## Decision

Generate a standard application with official CLI 11.0.24 using `--strict`,
`--skip-install`, `--skip-git` and npm. Transfer only the foundation files into the
existing repository, preserving instructions and excluding demonstration code.
Install compatible NestJS 11 and Config 4 packages, pin direct versions and keep
the npm lockfile. No global CLI installation or nested Git repository is needed.

Retain the generated build/test configuration. Add full `strict` mode, make
unsafe/floating promise lint rules errors, use Node 22 type declarations, and
provide non-mutating lint/format check commands. These changes enforce the
requested typing and verification requirements without replacing the compiler or
test runner.

## Consequences

The foundation is reproducible with `npm ci` and supports the current runtime.
Tooling major upgrades remain explicit follow-up work; transitive dependency
deprecations/advisories should be reviewed without automatically forcing a major
upgrade. The [README](../../README.md) records exact direct tool versions and
verification commands.

## References

- [NestJS 11 CLI options](https://docs.nestjs.com/v11/cli/usages)
- [NestJS 11 migration guide](https://docs.nestjs.com/v11/migration-guide)
- [NestJS 12 migration requirements and changed defaults](https://docs.nestjs.com/migration-guide)
- [Actual package manifest](../../package.json)
