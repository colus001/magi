# Interface translations

Shared, browser-safe i18next resources for web, Desktop, and React Native.
Import the pure `@magi/i18n` entry for locale negotiation or an isolated translator;
React consumers use `LanguageProvider` and `useI18n` from `@magi/i18n/react`.

`src/messages.ts` uses English source messages as keys. Each value contains Korean,
Japanese, and Simplified Chinese, in that order. Add all three translations together.
Use complete sentences with named `{{variables}}`, not concatenated translated words.
The `t` function checks keys and required interpolation variables. Tests verify that
translations preserve those variables, locale negotiation honors script/region and
preference order, and isolated translators do not leak language between runtimes.

`statusText` is for existing application-generated messages returned by pure client
helpers. Never pass user-authored messages, model output, source excerpts, filenames,
or raw upstream errors through it. These stay in their original language.

Apps own browser/OS language detection and device preference persistence. Keep this
package free of browser storage, native modules, server services, and model prompts.
Do not put language in server selection, account configuration, or conversation archives.

```sh
pnpm --filter @magi/i18n test
pnpm --filter @magi/i18n typecheck
```
