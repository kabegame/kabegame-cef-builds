# kabegame-cef-builds

Precompiled [CEF](https://github.com/chromiumembedded/cef) (Chromium Embedded Framework) for developing [Kabegame](https://github.com/kabegame/kabegame). The builds include H.264/AAC and Kabegame's CEF patches, so you can work on Kabegame without building Chromium yourself.

You only need to build CEF yourself if you change Kabegame's CEF patches (`third-patches/cef`).

Releases also carry the Android build of [rusty_v8](https://github.com/denoland/rusty_v8) (`librusty_v8.a` for `aarch64-linux-android`), which upstream no longer publishes and which is slow to build from source. See [rusty_v8 for Android](#rusty_v8-for-android).

## What's in a build

- Proprietary codecs (`proprietary_codecs=true`, `ffmpeg_branding=Chrome`): H.264, AAC and MP4 play out of the box.
- Official build with PGO and no debug symbols.
- Linux builds use Chromium's sysroot and run on glibc 2.25 or newer.
- Each archive holds one directory, `cef-build/`: the CEF runtime and resources, the `en-US`, `ja`, `ko`, `zh-CN` and `zh-TW` locales, headers, the `libcef_dll` wrapper source, CMake files, and `CREDITS.html`.

## Patches

| # | Patch | What it does |
|---|---|---|
| 02 | `drag-drop-client-events` | Adds `OnDragOver`, `OnDragLeave` and `OnDrop` to `CefDragHandler`, so a client can follow a drag from outside and take over the drop. |
| 03 | `drag-source-filenames` | Lets a client turn a drag started by the page into a drag of real local files, on Linux, macOS and Windows. |
| 04 | `per-browser-file-access` | Turns on `allow_file_access_from_file_urls` for a single browser, so `file://` pages can read files next to them. |
| 05 | `app-page-local-resources` | Lets one browser's app page load `file:` URLs, for example as an iframe `src`. |
| 06 | `app-page-file-subresources` | Gives that app page a `file:` loader for subresources, so `<img>` and `<video>` with `file:` URLs load. |
| 07 | `document-url-headers` | Tags non-http(s) requests with the URL of the document that made them and of its parent document; workers of `file:` documents can no longer read `file:`. |
| 08 | `no-embedded-frame-process-reuse` | Stops subframes from reusing a same-site renderer process that belongs to another browser. |
| 09 | `raf-local-root-only` | Runs `requestAnimationFrame` once per frame when a page has several iframes in the same process. |
| 10 | `no-wheel-zoom` | Lets a browser ignore Ctrl+wheel page zoom. |
| 11 | `frame-mouse-injection` | Adds `CefFrame` methods that map a point into a subframe and send mouse events straight to it, even when the parent page covers it. |
| 12 | `osr-device-scale` | On Wayland, keeps the device scale factor of off-screen browsers instead of forcing 1.0. |

Patches 04, 05, 06 and 10 stay off unless a browser is created with the matching `kabegame.*` key in `extra_info`. Patch 01 was dropped when CEF moved to Chromium 156. For how each patch works, see [`third-patches/cef/README.md`](https://github.com/kabegame/kabegame/blob/main/third-patches/cef/README.md) in the Kabegame repository.

## Downloads

Download from [Releases](../../releases). Releases are tagged with the Kabegame version, for example `v4.7.0`. Files are named:

```
kabegame-<version>-<target>-cef@<commit>.<ext>
```

- `<version>`: the Kabegame version the build was made for.
- `<target>`: the Rust target triple, for example `x86_64-unknown-linux-gnu`.
- `<commit>`: the first 9 characters of the commit that Kabegame's `deno task build:chromium` builds CEF from: the upstream CEF version plus Kabegame's patches. The same sources always give the same commit.
- `<ext>`: `tar.zst` (smaller) or `zip`. Both have the same contents.

In download URLs, `@` is encoded as `%40`.

Use the newest release for your Kabegame version. If your Kabegame checkout has changed `third-patches/cef` since that release, the build will not match your sources, so build CEF yourself.

## Usage

Set up Kabegame first as described in its [BUILD.md](https://github.com/kabegame/kabegame/blob/main/BUILD.md), then skip the CEF build step and extract the archive into the directory for your target:

| Target | Directory in the Kabegame checkout |
|---|---|
| `x86_64-unknown-linux-gnu` | `bin/linux/x86_64/` |
| `x86_64-pc-windows-msvc` | `bin/windows/x86_64/` |
| `aarch64-apple-darwin` | `bin/macos/arm64/` |

For example, on Linux:

```sh
cd kabegame
mkdir -p bin/linux/x86_64
tar --zstd -xf kabegame-4.7.0-x86_64-unknown-linux-gnu-cef@5d98bc9d3.tar.zst -C bin/linux/x86_64
```

This creates `bin/linux/x86_64/cef-build/`, which `deno task dev`, `deno task check` and `deno task b` use automatically. To keep the build somewhere else, set `CEF_PATH` to the extracted `cef-build` directory.

If you replace the build while `deno task dev` is running, quit dev completely and start it again so the new runtime is copied.

## Packaging

For maintainers. Releases are packaged by hand from a Kabegame checkout that has just built CEF. Binaries are uploaded to Releases and never committed to this repository.

Requirements: [Deno](https://deno.com), git, tar, zstd and zip. Check out this repository next to `kabegame`, or set `KABEGAME_DIR` to the Kabegame checkout.

1. In Kabegame, apply the patches and build CEF:

   ```sh
   deno task patch cef
   CEFBUILD=~/kabegame-cefbuild deno task build:chromium
   ```

2. In this repository:

   ```sh
   deno task pack
   ```

   This writes both archives to `<kabegame>/.kabegame/release/` and prints their sizes and SHA-256 checksums. It packs the build for the current machine only, and stops if the patched sources in `third/cef` differ from the last CEF build.

3. Upload both archives to a release tagged `v<version>`.

## rusty_v8 for Android

The Kabegame Android app links V8 through the `v8` crate. Upstream stopped publishing `aarch64-linux-android` archives, so Kabegame builds one from `third/rusty_v8` with the patches in [`third-patches/rusty_v8`](https://github.com/kabegame/kabegame/tree/main/third-patches/rusty_v8).

Files are named:

```
kabegame-<version>-aarch64-linux-android-rusty_v8@<id>.tar.zst
```

- `<version>`: the Kabegame version the archive was packed for.
- `<id>`: the first 9 characters of a hash of what decides the archive: the `v8` version in Kabegame's `Cargo.lock`, the `third/rusty_v8` commit and the content of the patches. The same sources always give the same id.

Each archive holds one directory, `rusty_v8-build/`, with `librusty_v8_simdutf_release_aarch64-linux-android.a` and the matching `src_binding_simdutf_release_aarch64-linux-android.rs`.

In a Kabegame checkout, download and extract the archive that matches your sources (Linux or macOS, needs `zstd` and `tar`):

```sh
deno task build:v8 --prebuilt
```

This creates `bin/android/arm64/rusty_v8-build/`, which `deno task b -c kabegame --mode android` uses automatically. Kabegame's release workflow does the same.

To publish a new archive after changing the `v8` version or the patches, build it on x86_64 Linux and pack it in the Kabegame checkout:

```sh
deno task build:v8
deno task build:v8 --pack
```

`--pack` checks that the build tree matches the sources, writes the archive to `<kabegame>/.kabegame/release/` and prints its SHA-256 checksum. Upload it to the release for that Kabegame version.

## License

CEF and Kabegame's patches are licensed under the BSD 3-Clause License (see [`LICENSE`](LICENSE)). V8 and rusty_v8 are licensed under the BSD 3-Clause and MIT licenses respectively; see the rusty_v8 repository for their third-party components. Chromium and its third-party components are covered by the licenses listed in `CREDITS.html`, which ships in every CEF archive.

**Source.** Each build is made from the upstream CEF version that Kabegame pins in `third/cef`, plus the patches in [`third-patches/cef`](https://github.com/kabegame/kabegame/tree/main/third-patches/cef). This covers the source requirements of LGPL components such as FFmpeg.

**Codecs.** These builds include H.264 and AAC decoders. These codecs may be covered by patents in some countries. You are responsible for obtaining any patent licenses your use requires.
