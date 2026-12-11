# Understanding the TypeScript configuration

## Learning objective

Explain what each option in this project's [tsconfig.json](../../tsconfig.json)
does, how the production build inherits those options, and how compiler checks
differ from runtime validation. This guide records the explanation from our
learning discussion against the repository's TypeScript **5.9.3** configuration.
Exact dependency versions and scripts live in [package.json](../../package.json).

## How the files fit together

`tsconfig.json` tells TypeScript how to check source code and how to generate
JavaScript. Options inside `compilerOptions` control checking, module handling
and output. Node.js executes the resulting JavaScript.

```text
TypeScript source → TypeScript compiler → JavaScript in dist/ → Node.js
     src/*.ts              ↑
                    tsconfig settings
```

The repository has three related configuration files:

| File                                             | Responsibility                                                                                        |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| [tsconfig.json](../../tsconfig.json)             | Shared TypeScript settings for the project.                                                           |
| [tsconfig.build.json](../../tsconfig.build.json) | Inherits the shared settings and excludes tests from normal build-file discovery.                     |
| [nest-cli.json](../../nest-cli.json)             | Configures Nest CLI, including the source directory and cleaning the output directory before a build. |

The explanations below describe the existing settings; they do not require
changing the configuration.

## Modules and imports

| Setting                                | Meaning in this project                                                                                                                                               |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"module": "nodenext"`                 | Uses Node.js module rules to decide whether each file emits CommonJS or ES modules.                                                                                   |
| `"moduleResolution": "nodenext"`       | Uses Node-compatible rules to locate files and packages referenced by imports.                                                                                        |
| `"resolvePackageJsonExports": true`    | Respects a dependency's `package.json` `exports` field, which declares its supported package entry points.                                                            |
| `"esModuleInterop": true`              | Improves compatibility when importing CommonJS packages with TypeScript's import syntax; generates compatibility helpers where needed.                                |
| `"allowSyntheticDefaultImports": true` | Allows default-import syntax for compatible modules without an explicitly declared default export. This option affects type checking, not emitted compatibility code. |
| `"baseUrl": "./"`                      | Lets TypeScript resolve non-relative imports starting from the directory containing this configuration.                                                               |

CommonJS uses `require()` and `module.exports`/`exports`; ES modules use `import`
and `export`. `nodenext` does not automatically make this an ES-module application.
The current `package.json` has no `"type": "module"`, so ordinary `.ts` source
files here emit CommonJS. You can still write `import` and `export` in TypeScript;
the compiler transforms them appropriately. File extensions and package settings
matter when using Node's module modes.

`module` and `moduleResolution` answer different questions: what module code to
generate, and how to find imported modules while checking the source. See the
[official Node module reference](https://www.typescriptlang.org/docs/handbook/modules/reference.html#node16-node18-node20-nodenext).

`esModuleInterop` already enables `allowSyntheticDefaultImports`, so listing both
is redundant but valid. `resolvePackageJsonExports` also defaults to true under
`nodenext` resolution. Explicit settings can make those choices visible.

`baseUrl` does not rewrite import paths in generated JavaScript or teach Node.js
custom path resolution. For example, a project-root import may pass TypeScript
checking yet fail when Node cannot resolve that same path. It is not a runtime
alias configuration; the existing relative imports avoid that mismatch.

## Generated output

| Setting                  | Meaning in this project                                                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `"target": "ES2023"`     | Sets the JavaScript language level for emitted code and influences the default standard-library type declarations.                   |
| `"outDir": "./dist"`     | Writes emitted output into `dist/`.                                                                                                  |
| `"declaration": true`    | Generates `.d.ts` files describing exported types and signatures. These describe code without containing executable implementations. |
| `"sourceMap": true`      | Generates `.js.map` files so source-map-aware debuggers can connect generated JavaScript to the original TypeScript.                 |
| `"removeComments": true` | Removes source comments from emitted JavaScript. It does not remove string values, such as the server-owned prompt.                  |
| `"incremental": true`    | Saves compiler information in a `.tsbuildinfo` file so later compilations can reuse previous work.                                   |

For example, compiling a controller can produce these files in the corresponding
output directory:

```text
health.controller.ts
        ↓
health.controller.js       executable JavaScript
health.controller.d.ts     exported type declarations
health.controller.js.map   debugging information
```

Declaration files are especially useful when publishing a library for other
TypeScript projects. They are less necessary for running this backend, but keeping
them enabled is valid. Source maps require debugger/runtime support to be used;
generating them alone does not configure every stack-trace display.

`target` does not select or install a Node.js version and does not add polyfills
for missing runtime APIs. The project's Node version is a separate requirement
documented in the [README](../../README.md#prerequisites-and-versions).

## NestJS decorators and metadata

| Setting                          | Meaning                                                                                                                                    |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `"experimentalDecorators": true` | Enables the legacy TypeScript decorator system used by this NestJS setup, including `@Module()`, `@Controller()` and parameter decorators. |
| `"emitDecoratorMetadata": true`  | Emits runtime type metadata for decorated declarations. Nest uses it to identify constructor dependencies and DTO classes.                 |

For example, the actual
[ChatController](../../src/modules/chat/presentation/controllers/chat.controller.ts)
declares its dependency through a constructor:

```ts
@Controller('chat')
export class ChatController {
  constructor(private readonly sendMessage: SendMessageUseCase) {}
  // HTTP handler omitted from this illustration.
}
```

Emitted metadata lets Nest identify the `SendMessageUseCase` class as the
constructor dependency. The `reflect-metadata` package supports reading this
metadata at runtime.

This does not preserve arbitrary TypeScript types or interfaces in JavaScript.
`ModelRegistryPort` and `TextGenerationPort` disappear during compilation. The
application now uses the explicit `MODEL_REGISTRY` symbol as its runtime DI key;
the registry stores the configured generators. The
[architecture guide](../architecture/overview.md#di-binding) explains that binding.
See the [metadata documentation](https://www.typescriptlang.org/tsconfig/emitDecoratorMetadata.html)
for how these options change emitted code.

## Type checking

| Setting                                    | What it checks                                                                                                                                                                  |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"strict": true`                           | Enables the family of strict type-checking rules. It does not enable every optional TypeScript check.                                                                           |
| `"strictNullChecks": true`                 | Requires handling `null` and `undefined` when a value might contain them.                                                                                                       |
| `"noImplicitAny": true`                    | Reports cases where TypeScript would otherwise infer an unintended `any`. It does not prohibit explicitly writing `any`; the repository's ESLint rules address that separately. |
| `"strictBindCallApply": true`              | Checks that arguments passed through `.bind()`, `.call()` and `.apply()` match the original function.                                                                           |
| `"noFallthroughCasesInSwitch": true`       | Reports nonempty `switch` cases that can continue into the next case without a terminating operation such as `break` or `return`. Empty cases can still share a body.           |
| `"forceConsistentCasingInFileNames": true` | Checks that imports use the correct filename casing, helping catch code that works on a case-insensitive filesystem but fails on Linux.                                         |

`strictNullChecks` catches this illustrative mistake:

```ts
function greet(name?: string) {
  return name.toUpperCase(); // Error: name might be undefined.
}
```

Handle the missing value explicitly:

```ts
function greet(name?: string) {
  return (name ?? 'Guest').toUpperCase();
}
```

Here `name?: string` permits an omitted argument, so inside the function its type
is `string | undefined`. The `??` operator supplies a fallback for a nullish value.

`strictNullChecks`, `noImplicitAny` and `strictBindCallApply` are already enabled
by `strict: true`. Listing them individually is redundant but makes the choices
explicit. The other checks in the table are separate settings. See
[strict-mode documentation](https://www.typescriptlang.org/tsconfig/strict.html).

## Compatibility and checking time

`"isolatedModules": true` checks that the source is compatible with tools that
transpile one file at a time without analyzing the whole project's type system.
It can flag constructs whose transformation requires information from another
file. It does not disable normal project-wide type checking or isolate modules
at runtime. See the
[isolatedModules documentation](https://www.typescriptlang.org/tsconfig/isolatedModules.html).

`"skipLibCheck": true` skips checking the internal consistency of declaration
files (`.d.ts`), including dependency declarations. TypeScript still uses those
declarations to check your application code. This reduces checking time but can
hide conflicts inside declaration files. It does not disable checks of your
ordinary `.ts` source. See the
[skipLibCheck documentation](https://www.typescriptlang.org/tsconfig/skipLibCheck.html).

## Build configuration and commands

The actual [tsconfig.build.json](../../tsconfig.build.json) contains:

```json
{
  "extends": "./tsconfig.json",
  "exclude": ["node_modules", "test", "dist", "**/*spec.ts"]
}
```

`extends` inherits the main configuration. `exclude` keeps dependencies, the E2E
test directory, previous output and matching spec files out of normal build-file
discovery. Exclusion is not an import firewall: a file can still enter the program
through an import. Application code should not import tests.

The root configuration has no explicit `files` or `include`, so TypeScript uses
its default file discovery. The build configuration narrows that discovery with
the exclusions above; the ordinary typecheck also checks test source.

| Command              | What happens                                                                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run typecheck`  | Runs `tsc --noEmit --incremental false`: checks types without emitting JavaScript and overrides the configured incremental cache.                      |
| `npm run build`      | Runs `nest build` with the build configuration to generate the application in `dist/`. Nest CLI's `deleteOutDir` setting cleans previous output first. |
| `npm run start:prod` | Runs `node dist/main` against already compiled output. It does not compile the application.                                                            |

## Compiler checks and runtime validation

TypeScript checks the source before execution; it does not validate JSON arriving
over HTTP. A caller can submit an invalid body even when the application compiles.
That is why the backend also has a
[DTO](../../src/modules/chat/presentation/dto/send-message.dto.ts) and a
[validation pipe](../../src/modules/chat/presentation/dto/chat-validation.pipe.ts).
Environment settings similarly need their own
[runtime validator](../../src/config/environment.ts).

Compiler options, HTTP validation and environment validation address different
inputs at different stages of the application's lifecycle.

## Self-check

1. Why does this project currently emit CommonJS despite using `import` in source?
   Expected explanation: `nodenext` follows Node's file/package rules, and this
   package has no `"type": "module"` for its ordinary `.ts` files.
2. Why can `npm run typecheck` succeed while an HTTP request is invalid?
   Expected explanation: it checks program types, not data submitted later at runtime.

For a read-only exercise, inspect the effective build configuration:

```sh
npx --no-install tsc --showConfig -p tsconfig.build.json
```

Look for inherited compiler options and verify that application files are included
while test files are absent from the selected source list. This command prints
configuration without building the application or contacting an LLM provider.

## Further references

- [TypeScript configuration reference](https://www.typescriptlang.org/tsconfig/)
- [CommonJS import interoperability](https://www.typescriptlang.org/tsconfig/esModuleInterop.html)
- [Package export resolution](https://www.typescriptlang.org/tsconfig/resolvePackageJsonExports.html)
- [Base directory for module resolution](https://www.typescriptlang.org/tsconfig/baseUrl.html)
- [NestJS foundation](nestjs-foundation.md)
- [Foundation toolchain decision](../adr/001-foundation-toolchain.md)
