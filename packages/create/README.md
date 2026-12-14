# create-draeven

Scaffold a Draeven bot project.

`create-draeven` is **0.1.10**. It scaffolds `@draeven/core` `^0.1.9`. Node.js 20+.

```bash
npm create draeven@latest my-bot
cd my-bot
```

Explicit form, and the direct bin:

```bash
npm create draeven@latest -- init my-bot
npx create-draeven init my-bot
npx create-draeven my-bot
```

Draeven Desk (the operations UI from `@draeven/bridge` `^0.1.0`). The flag name is `--with-dashboard`:

```bash
npm create draeven@latest my-bot -- --with-dashboard
npx create-draeven init my-bot --with-dashboard
```

Writes `draeven.config.js`, `src/main.ts` (loads `.env`, calls `Start`), `src/commands/ping.ts`, `src/commands/later.ts`, `src/commands/letters.ts`, `src/events/ready.ts`, `src/events/letters.ts` (`use()`), `scripts/dev.mjs`, `tsconfig.json`, `.gitignore`, `.env.example`, and `README.md`. Existing files are left as they are.

`--with-dashboard` also adds `@draeven/bridge`, a richer `.env.example` (OAuth / bridge / Desk), `src/desk-main.ts`, and `pnpm desk`.

`pnpm start` builds and runs the bot. `pnpm dev` is the hot-reload loop. In an interactive terminal, type `stop` and press Enter. Ctrl+C and `SIGTERM` shut down the same way. The generated project does not install its own stdin listener; `@draeven/core` does.

```bash
# copy .env.example → .env and set DISCORD_TOKEN
pnpm install
pnpm start
```

Commands are loaded from the compiled folder in `draeven.config.js` (default `./dist/commands`).
