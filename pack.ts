/**
 * 把 kabegame 仓库里导出的 CEF 运行时（`bin/<平台>/<架构>/cef-build`，由
 * `deno task build:chromium` 产出）打成 .tar.zst、.tar.gz、.zip 三种包，放到
 * `<kabegame>/.kabegame/release/`（git 忽略，不进本仓库）。
 *
 * 用法：
 *   deno task pack
 *   KABEGAME_DIR=/path/to/kabegame deno task pack   # 默认是本仓库旁边的 ../kabegame
 *
 * 包名：kabegame-<版本>-<目标三元组>-cef@<提交>
 *   - 版本：kabegame `Cargo.toml` 的 `[workspace.package] version`（set-version 的唯一来源）
 *   - 三元组：当前宿主（Deno.build.target），只打宿主平台的 cef-build
 *   - 提交：`third/cef` 的 `kabegame-build` 分支。build:chromium 把「上游 pin +
 *     third-patches/cef」固化成这个提交再交给 automate-git，作者与日期钉死，
 *     哈希只取决于 (上游 pin, 打补丁后的源码)，换机器重算也相同。
 *
 * 包内只有一个顶层目录 `cef-build/`，解压到 kabegame 的 `bin/<平台>/<架构>/` 即可用。
 *
 * 导出目录本身不记录它是用哪个提交编的，这里能核对的只有「third/cef 当前打着
 * 补丁的源码 == 上次固化的提交」。上次 build:chromium 固化之后没编完就失败的话，
 * 导出目录可能还是更早的产物，这一点核对不到。
 *
 * 需要：git、tar、zstd、gzip、zip。
 */

import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CEF_BUILD_BRANCH = "kabegame-build";
const HASH_LENGTH = 9;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KABEGAME_DIR = path.resolve(
  Deno.env.get("KABEGAME_DIR") ?? path.join(HERE, "..", "kabegame"),
);

/** Deno.build → kabegame `bin/<平台>/<架构>` 的目录名（同 kabegame scripts/paths.ts）。 */
const PLATFORM = ({ linux: "linux", darwin: "macos", windows: "windows" } as Record<string, string>)[
  Deno.build.os
];
const ARCH = ({ x86_64: "x86_64", aarch64: "arm64" } as Record<string, string>)[Deno.build.arch];

/** 各平台的 CEF 运行时主体，用来确认导出目录不是空的。 */
const RUNTIME_LIB: Record<string, string> = {
  linux: "libcef.so",
  windows: "libcef.dll",
  macos: "Chromium Embedded Framework.framework",
};

const decoder = new TextDecoder();

function die(message: string): never {
  throw new Error(message);
}

interface ExecOptions {
  cwd?: string;
  env?: Record<string, string>;
}

async function exec(
  cmd: string,
  args: string[],
  opts: ExecOptions = {},
): Promise<{ success: boolean; stdout: string; stderr: string }> {
  let out: Deno.CommandOutput;
  try {
    out = await new Deno.Command(cmd, {
      args,
      cwd: opts.cwd,
      env: opts.env,
      stdout: "piped",
      stderr: "piped",
    }).output();
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) die(`找不到命令 ${cmd}`);
    throw e;
  }
  return {
    success: out.success,
    stdout: decoder.decode(out.stdout).trim(),
    stderr: decoder.decode(out.stderr).trim(),
  };
}

async function capture(cmd: string, args: string[], opts: ExecOptions = {}): Promise<string> {
  const out = await exec(cmd, args, opts);
  if (!out.success) die(`${cmd} ${args.join(" ")} 失败：\n${out.stderr}`);
  return out.stdout;
}

/** 跑一个长任务，stdout 写进 `stdoutFile`（给了的话）或继承终端。 */
async function run(
  cmd: string,
  args: string[],
  opts: ExecOptions & { stdoutFile?: string } = {},
): Promise<void> {
  const file = opts.stdoutFile
    ? await Deno.open(opts.stdoutFile, { write: true, create: true, truncate: true })
    : undefined;
  let child: Deno.ChildProcess;
  try {
    child = new Deno.Command(cmd, {
      args,
      cwd: opts.cwd,
      env: opts.env,
      stdout: file ? "piped" : "inherit",
      stderr: "inherit",
    }).spawn();
  } catch (e) {
    file?.close();
    if (e instanceof Deno.errors.NotFound) die(`找不到命令 ${cmd}`);
    throw e;
  }
  // pipeTo 结束时会关掉 file
  const [status] = await Promise.all([
    child.status,
    file ? child.stdout.pipeTo(file.writable) : Promise.resolve(),
  ]);
  if (!status.success) die(`${cmd} ${args.join(" ")} 失败（退出码 ${status.code}）`);
}

async function checkTools(): Promise<void> {
  // 只看能不能启动；zip 用 -h，`zip -v` 在 stdout 不是终端时会去读 stdin
  const probes: [string, string[]][] = [
    ["git", ["--version"]],
    ["tar", ["--version"]],
    ["zstd", ["--version"]],
    ["gzip", ["--version"]],
    ["zip", ["-h"]],
  ];
  const missing: string[] = [];
  for (const [cmd, args] of probes) {
    try {
      await new Deno.Command(cmd, { args, stdout: "null", stderr: "null" }).output();
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) missing.push(cmd);
      else throw e;
    }
  }
  if (missing.length) die(`缺少命令：${missing.join("、")}`);
}

async function readKabegameVersion(): Promise<string> {
  const cargo = await Deno.readTextFile(path.join(KABEGAME_DIR, "Cargo.toml"));
  const m = cargo.match(/\[workspace\.package\][^[]*?version\s*=\s*"([^"]+)"/s);
  if (!m) die("kabegame 的 Cargo.toml 里找不到 [workspace.package] version");
  return m[1];
}

/**
 * 取 build:chromium 固化的 CEF 提交，并核对 third/cef 当前打着补丁的源码和它一致。
 * 打补丁后的 tree 用临时 index 算（同 build:chromium 的 stageCefPatchesAsCommit），
 * 不碰 third/cef 的工作区和真实 index。
 */
async function readCefBuildCommit(): Promise<string> {
  const cefSource = path.join(KABEGAME_DIR, "third", "cef");
  const git = (args: string[], env?: Record<string, string>) =>
    capture("git", ["-C", cefSource, ...args], { env });

  const head = await git(["rev-parse", "HEAD"]);
  const staged = await exec("git", [
    "-C",
    cefSource,
    "rev-parse",
    "--verify",
    "--quiet",
    `${CEF_BUILD_BRANCH}^{commit}`,
  ]);
  if (!staged.success) {
    die(`third/cef 没有 ${CEF_BUILD_BRANCH} 分支，还没跑过 deno task build:chromium`);
  }
  const commit = staged.stdout;
  const [parent, stagedTree] = (
    await git(["rev-parse", `${CEF_BUILD_BRANCH}^`, `${CEF_BUILD_BRANCH}^{tree}`])
  ).split("\n");

  if (parent !== head) {
    die(
      `third/cef 的上游 pin 是 ${head.slice(0, HASH_LENGTH)}，上次构建用的是 ` +
        `${parent.slice(0, HASH_LENGTH)}。换过 CEF 版本，先重新 deno task build:chromium`,
    );
  }

  const tmp = await Deno.makeTempDir({ prefix: "kabegame-cef-index-" });
  let tree: string;
  try {
    const env = { GIT_INDEX_FILE: path.join(tmp, "index") };
    await git(["read-tree", head], env);
    await git(["add", "-A"], env);
    tree = await git(["write-tree"], env);
  } finally {
    await Deno.remove(tmp, { recursive: true });
  }
  if (tree !== stagedTree) {
    die(
      `third/cef 当前的源码和上次构建固化的 ${commit.slice(0, HASH_LENGTH)} 不一致。\n` +
        "补丁没打的话先 deno task patch cef；补丁改过的话先重新 deno task build:chromium",
    );
  }
  return commit;
}

function archiveBase(version: string, triple: string, cefCommit: string): string {
  return `kabegame-${version}-${triple}-cef@${cefCommit.slice(0, HASH_LENGTH)}`;
}

async function isGnuTar(): Promise<boolean> {
  return (await capture("tar", ["--version"])).includes("GNU tar");
}

async function sha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  const f = await Deno.open(file);
  for await (const chunk of f.readable) hash.update(chunk);
  return hash.digest("hex");
}

function formatSize(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

async function removeIfExists(file: string): Promise<void> {
  await Deno.remove(file).catch((e) => {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  });
}

async function main(): Promise<void> {
  if (!PLATFORM || !ARCH) die(`不支持的平台：${Deno.build.target}`);

  const cefDir = path.join(KABEGAME_DIR, "bin", PLATFORM, ARCH, "cef-build");
  const runtime = path.join(cefDir, RUNTIME_LIB[PLATFORM]);
  try {
    await Deno.stat(runtime);
  } catch {
    die(`导出目录里没有 ${RUNTIME_LIB[PLATFORM]}：${cefDir}\n先在 kabegame 里跑 deno task build:chromium`);
  }

  await checkTools();
  const version = await readKabegameVersion();
  const cefCommit = await readCefBuildCommit();
  const base = archiveBase(version, Deno.build.target, cefCommit);

  const outDir = path.join(KABEGAME_DIR, ".kabegame", "release");
  await Deno.mkdir(outDir, { recursive: true });

  console.log(`CEF 导出目录：${cefDir}`);
  console.log(`CEF 提交：${cefCommit}（${CEF_BUILD_BRANCH}）`);
  console.log(`输出：${path.join(outDir, base)}.{tar.zst,tar.gz,zip}`);

  const parent = path.dirname(cefDir);
  const entry = path.basename(cefDir); // 恒为 cef-build，也是包里的顶层目录
  const tarFile = path.join(outDir, `${base}.tar.partial`);
  const outputs = ["tar.zst", "tar.gz", "zip"].map((ext) => ({
    final: path.join(outDir, `${base}.${ext}`),
    partial: path.join(outDir, `${base}.${ext}.partial`),
  }));
  const [zst, gz, zip] = outputs;

  try {
    // 先打一份未压缩的 tar，zstd 与 gzip 共用，保证两种包内容相同
    console.log("打 tar…");
    const gnu = await isGnuTar();
    const tarArgs = gnu
      // 不带本机用户名；MSYS2 的 GNU tar 会把 C:\… 里的冒号当远程主机
      ? [
        "--sort=name",
        "--owner=0",
        "--group=0",
        "--numeric-owner",
        ...(Deno.build.os === "windows" ? ["--force-local"] : []),
      ]
      : ["--uid", "0", "--gid", "0", "--uname", "root", "--gname", "root"];
    await run("tar", [...tarArgs, "-cf", tarFile, "-C", parent, entry], {
      // macOS 的 bsdtar 默认会塞进 ._* 扩展属性文件
      env: { COPYFILE_DISABLE: "1" },
    });

    for (const o of outputs) await removeIfExists(o.partial);
    console.log("压缩 tar.zst、tar.gz、zip（并行）…");
    await Promise.all([
      run("zstd", ["-19", "-T0", "-q", "-f", tarFile, "-o", zst.partial]),
      // -n：不写原文件名与时间戳
      run("gzip", ["-9", "-n", "-c", tarFile], { stdoutFile: gz.partial }),
      // -y：符号链接原样存（macOS framework 里有）；-X：不存 uid/gid 等扩展属性
      run("zip", ["-r", "-9", "-y", "-X", "-q", zip.partial, entry], { cwd: parent }),
    ]);

    for (const o of outputs) await Deno.rename(o.partial, o.final);
  } finally {
    await removeIfExists(tarFile);
    for (const o of outputs) await removeIfExists(o.partial);
  }

  console.log("");
  for (const o of outputs) {
    const { size } = await Deno.stat(o.final);
    console.log(`${path.basename(o.final)}  ${formatSize(size)}`);
    console.log(`  sha256 ${await sha256(o.final)}`);
  }
}

try {
  await main();
} catch (e) {
  console.error(`✗ ${e instanceof Error ? e.message : e}`);
  Deno.exit(1);
}
