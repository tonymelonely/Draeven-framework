import { mkdtemp, readFile, access, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";

test("draeven init writes config and ping command", async () => {
  const root = await mkdtemp(join(tmpdir(), "draeven-init-"));
  const cli = fileURLToPath(new URL("./cli.js", import.meta.url));
  const result = spawnSync(process.execPath, [cli, "init", root], {
    encoding: "utf8",
  });

  assert.equal(result.status, 0, result.stderr);
  const config = await readFile(join(root, "draeven.config.js"), "utf8");
  assert.match(config, /dist\/commands/);
  assert.match(config, /dist\/events/);
  await access(join(root, "src", "events", "ready.ts"));
  await access(join(root, "src", "events", "letters.ts"));
  await access(join(root, "src", "commands", "later.ts"));
  await access(join(root, "src", "commands", "letters.ts"));
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  assert.match(pkg.dependencies["@draeven/core"], /\^0\.1\.9/);
  assert.equal(pkg.dependencies["@draeven/bridge"], undefined);
  assert.ok(pkg.devDependencies["@types/node"]);
  assert.match(pkg.scripts.start, /node dist\/main\.js/);
  assert.match(pkg.scripts.watch, /tsc/);
  assert.match(pkg.scripts.dev, /scripts\/dev\.mjs/);
  await access(join(root, "scripts", "dev.mjs"));
  const tsconfig = JSON.parse(await readFile(join(root, "tsconfig.json"), "utf8")) as {
    compilerOptions: { types?: string[] };
  };
  assert.deepEqual(tsconfig.compilerOptions.types, ["node"]);
  const main = await readFile(join(root, "src", "main.ts"), "utf8");
  assert.match(main, /function loadEnv/);
  assert.match(main, /\.env/);
  assert.match(main, /watch:\s*true/);
  assert.doesNotMatch(main, /function stop/);
  assert.doesNotMatch(main, /process\.once\("SIGINT"/);
  const dev = await readFile(join(root, "scripts", "dev.mjs"), "utf8");
  assert.match(dev, /bot\.kill\("SIGINT"\)/);
  const ping = await readFile(join(root, "src", "commands", "ping.ts"), "utf8");
  assert.match(ping, /command\(\s*"ping"/);
  await access(join(root, ".gitignore"));
  await access(join(root, ".env.example"));
  await access(join(root, "README.md"));

  await assert.rejects(access(join(root, "commands")));
});

test("draeven init respects --commands", async () => {
  const root = await mkdtemp(join(tmpdir(), "draeven-init-"));
  const cli = fileURLToPath(new URL("./cli.js", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [cli, "init", root, "--commands", "./src/commands"],
    { encoding: "utf8" }
  );

  assert.equal(result.status, 0, result.stderr);
  const ping = await readFile(join(root, "src", "commands", "ping.ts"), "utf8");
  assert.match(ping, /command\(\s*"ping"/);
});

test("draeven init --with-dashboard adds bridge scaffold", async () => {
  const root = await mkdtemp(join(tmpdir(), "draeven-init-dash-"));
  const cli = fileURLToPath(new URL("./cli.js", import.meta.url));
  const result = spawnSync(process.execPath, [cli, "init", root, "--with-dashboard"], {
    encoding: "utf8",
  });

  assert.equal(result.status, 0, result.stderr);
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
    dependencies: Record<string, string>;
  };
  assert.match(pkg.dependencies["@draeven/core"], /\^0\.1\.9/);
  assert.match(pkg.dependencies["@draeven/bridge"], /\^0\.1\.0/);
  assert.match(pkg.scripts.desk, /desk-main/);
  const env = await readFile(join(root, ".env.example"), "utf8");
  assert.match(env, /DASHBOARD=embedded/);
  assert.match(env, /BRIDGE_SECRET/);
  const main = await readFile(join(root, "src", "main.ts"), "utf8");
  assert.match(main, /@draeven\/bridge/);
  assert.match(main, /startDashboard/);
  await access(join(root, "src", "desk-main.ts"));
  const readme = await readFile(join(root, "README.md"), "utf8");
  assert.match(readme, /Draeven Desk/);
  assert.match(readme, /--with-dashboard/);
  const mainStop = await readFile(join(root, "src", "main.ts"), "utf8");
  assert.doesNotMatch(mainStop, /function stop/);
  const desk = await readFile(join(root, "src", "desk-main.ts"), "utf8");
  assert.doesNotMatch(desk, /function stop/);
  assert.match(desk, /startDesk/);
});

test("short folder form matches init", async () => {
  const root = await mkdtemp(join(tmpdir(), "draeven-short-"));
  const cli = fileURLToPath(new URL("./cli.js", import.meta.url));
  const result = spawnSync(process.execPath, [cli, root], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  await access(join(root, "draeven.config.js"));
  await access(join(root, "src", "main.ts"));
  await access(join(root, "src", "commands", "ping.ts"));
});

test("flags after the folder match npm create -- forwarding", async () => {
  const root = await mkdtemp(join(tmpdir(), "draeven-forward-"));
  const cli = fileURLToPath(new URL("./cli.js", import.meta.url));
  const result = spawnSync(process.execPath, [cli, root, "--with-dashboard"], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  await access(join(root, "src", "desk-main.ts"));
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
    dependencies: Record<string, string>;
  };
  assert.match(pkg.dependencies["@draeven/bridge"], /\^0\.1\.0/);
});

test("init with no folder writes the current directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "draeven-cwd-"));
  const cli = fileURLToPath(new URL("./cli.js", import.meta.url));
  const result = spawnSync(process.execPath, [cli, "init"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  await access(join(root, "draeven.config.js"));
  await access(join(root, "src", "events", "ready.ts"));
});

test("invalid commands and missing flag values print usage", () => {
  const cli = fileURLToPath(new URL("./cli.js", import.meta.url));
  const invalid = spawnSync(process.execPath, [cli, "build"], { encoding: "utf8" });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Usage/);

  const missing = spawnSync(process.execPath, [cli, "init", "--commands"], { encoding: "utf8" });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Usage/);

  const extra = spawnSync(process.execPath, [cli, "init", "one", "two"], { encoding: "utf8" });
  assert.equal(extra.status, 1);

  const help = spawnSync(process.execPath, [cli, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /npm create draeven@latest my-bot/);
});

test("a second init does not overwrite an existing command", async () => {
  const root = await mkdtemp(join(tmpdir(), "draeven-existing-"));
  const cli = fileURLToPath(new URL("./cli.js", import.meta.url));
  const first = spawnSync(process.execPath, [cli, "init", root], { encoding: "utf8" });
  assert.equal(first.status, 0, first.stderr);
  const pingPath = join(root, "src", "commands", "ping.ts");
  await writeFile(pingPath, "export const ping = 1;\n");
  const second = spawnSync(process.execPath, [cli, root], { encoding: "utf8" });
  assert.equal(second.status, 0, second.stderr);
  assert.equal(await readFile(pingPath, "utf8"), "export const ping = 1;\n");
});

test("standard and desk scaffolds typecheck", async () => {
  const repo = fileURLToPath(new URL("../../..", import.meta.url));
  const cli = fileURLToPath(new URL("./cli.js", import.meta.url));
  const coreTypes = join(repo, "packages", "core", "dist", "index.d.ts");
  const bridgeTypes = join(repo, "packages", "bridge", "dist", "index.d.ts");
  await access(coreTypes);
  await access(bridgeTypes);

  for (const withDashboard of [false, true]) {
    const root = await mkdtemp(join(tmpdir(), withDashboard ? "draeven-tsc-desk-" : "draeven-tsc-"));
    const args = withDashboard ? [cli, root, "--with-dashboard"] : [cli, root];
    const result = spawnSync(process.execPath, args, { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);

    const tsconfig = JSON.parse(await readFile(join(root, "tsconfig.json"), "utf8")) as {
      compilerOptions: Record<string, unknown>;
    };
    tsconfig.compilerOptions.paths = {
      "@draeven/core": [coreTypes],
      "@draeven/bridge": [bridgeTypes],
    };
    tsconfig.compilerOptions.typeRoots = [join(repo, "node_modules", "@types")];
    await writeFile(join(root, "tsconfig.json"), `${JSON.stringify(tsconfig, null, 2)}\n`);

    const tsc = spawnSync(
      process.execPath,
      [
        join(repo, "node_modules", "typescript", "lib", "tsc.js"),
        "-p",
        join(root, "tsconfig.json"),
        "--noEmit",
        "--pretty",
        "false",
      ],
      { cwd: repo, encoding: "utf8" }
    );
    assert.equal(tsc.status, 0, `${tsc.stdout}\n${tsc.stderr}`);
  }
});
