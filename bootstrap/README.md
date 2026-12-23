# bootstrap

The getty-bun bootstrap: the starters that install the pinned Bun before Bun exists, the
version table they are pinned from, and the pin render that connects the two. Plan and
interface: [docs/plan.md](../docs/plan.md), "Starter interface (MVP)". Decisions:
[ADR 0001](../docs/adr/0001-layout-and-delivery.md),
[ADR 0004](../docs/adr/0004-one-starter-per-os.md),
[ADR 0005](../docs/adr/0005-bun-pin-and-version-table.md).

| File | What it is |
|---|---|
| `versions.json` | The reviewed version table: per Bun version and target the archive, its SHA256 and the single expected member |
| `render-pin.ts` | The pin render: writes the pin block for one version into the starters, or checks them |
| `getty-bun.sh`, `getty-bun.ps1` | The starters (POSIX `sh` on Linux and macOS, Windows PowerShell 5.1 and 7); each carries one pin block |
| `getty-bun.cmd` | The polyglot for Claude Code hooks in shell form (below, "Polyglot"); it carries no pin block |
| `render-template.ts` | Generates the starters of the skilletor template `getty-bun-install` (`skills/getty-bun-install/bootstrap/*.njk`) from the starters and the whole table and copies `getty-bun.cmd` there, or checks them |
| `render-launcher.ts` | Generates the one-line installer `install.sh` at the repository root, which carries the user launcher `getty-bun` (below, "Launcher"), or checks it |

This README is the contract the starters and the scenario suite code against: the table
fields, the pin block format, the render CLI, the receipt and the `.installing` record
below are behavior.

## Version table: `versions.json`

```json
{
  "versions": {
    "1.4.5": {
      "targets": {
        "linux-x64": {
          "archive": "bun-linux-x64.zip",
          "sha256": "94559b3b528995a49452f9f2404cec74f2efd7d06e0a000a8cd214b02c3666eb",
          "member": "bun-linux-x64/bun"
        }
      }
    }
  }
}
```

(One target shown; every version lists all seven.)

- `versions` maps an exact Bun version to its entry. A new version is a new key; existing
  entries are never edited.
- `targets` holds exactly seven targets: `linux-x64`, `linux-x64-baseline`,
  `linux-aarch64`, `darwin-x64`, `darwin-aarch64`, `windows-x64`,
  `windows-x64-baseline`. A missing or an extra target fails the render. musl and
  `windows-aarch64` come later as new targets in the render and the starters, then in
  the table (ADR 0005). There is no `darwin-x64-baseline` (below, "macOS").
- `archive`: the release asset's file name, a plain `.zip` name. The download URL is
  `<base>/bun-v<version>/<archive>`, `<base>` being `GETTY_BUN_MIRROR` or
  `https://github.com/oven-sh/bun/releases/download` (for Bun's own assets this is the
  plan's `bun-<target>.zip`). `GETTY_BUN_MIRROR` takes the downloader's schemes:
  `getty-bun.sh` those of curl (http, https, file, ...) or, without curl, of wget (http,
  https, ftp; no file); `getty-bun.ps1` http, https and file. (file with curl: executed,
  CI 45589361806, scenario jobs linux-x64 139119150180 and linux-arm64 139119150223; the
  wget path: the suite never runs it; by hand, GNU Wget 1.25.0 on Linux, a file mirror
  ends in `failed (wget exit 1): <url>: Unsupported scheme.`. A failed wget download's
  line ends with the last line of wget's own stderr, as a curl one ends with curl's
  (k17; `bootstrap/test/wget-reason.test.ts`). file with `getty-bun.ps1`: executed,
  CI 45589361806, scenario jobs Windows PowerShell 5.1 139119150551 and PowerShell 7
  139119150607, and a local run with pwsh 7 on Linux, not in CI.)
  From 0.3.4 (k93), both starters follow redirects from an https mirror (the default
  GitHub one included) only to https and refuse any other with one `getty-bun: ` line
  before the request is made (`download of <url> failed: refused the redirect … which
  is not https`); the pinned SHA256 guards the bytes either way, the check keeps the
  download off plain http. From an http or file mirror `getty-bun.sh` leaves redirects
  to curl and wget as before; `getty-bun.ps1` follows them itself there too (308
  included), and a `Location`
  that is neither http nor https ends with its own `getty-bun: ` line. `getty-bun.sh`
  gives curl `--proto =https --proto-redir =https`, which curl has from 7.21.0 (curl's
  `docs/options-in-versions` and the `Added:` lines of `docs/cmdline-opts/proto.md` and
  `proto-redir.md`; source-checked, curl master, 2026-12-10). The line naming the refused
  target comes from curl's `%{url_effective}` (executed with curl 8.14.1); a curl that
  does not report the refused URL there gives the generic `failed (curl exit 1): …` line,
  still exit 1 (source-checked, `getty-bun.sh` `fetch`; not executed). wget has no such
  switch outside recursive mode (`--https-only` is read only in `src/recur.c`,
  source-checked; GNU Wget 1.25.0 with it followed https to http, executed), so the
  starter runs wget once per hop with `--max-redirect=0 -S` and follows a `Location`
  itself, at most 50 hops. `getty-bun.ps1` follows redirects itself (at most 50, http and
  https only), since .NET Framework under Windows PowerShell 5.1 follows https to http
  (source-checked, referencesource `ec9fa9a`,
  `System/net/System/Net/HttpWebRequest.cs:5716-5800`) (k93). (`getty-bun.sh` with curl
  8.14.1 and wget 1.25.0: executed, `bootstrap/test/redirect-https.test.ts`, on Linux with
  a local https fixture server: no request reached the http listener. `getty-bun.ps1`:
  executed under pwsh 7.7.1 on Linux against local servers, and on Windows in CI
  48614667564 at `f6f2780`: `bootstrap/test/redirect-https.test.ts`, all 11 rows passed
  on Windows PowerShell 5.1 (job 149396122803) and on PowerShell 7 (job 149396122791).)
- `sha256`: the archive's SHA256, 64 lowercase hex digits, copied from the signature-
  verified `SHASUMS256.txt` (below). The starter checks it before unpacking; it never
  reads a checksum from a file next to the archive.
- `member`: the one file the starter extracts, by name, to the slot's `bin/bun` or
  `bin\bun.exe`. A relative path of `/`-separated segments of `[0-9A-Za-z._-]`, no
  segment `.` or `..`.

**Archive contents.** An archive is accepted when its entries are exactly `member` plus
directory entries for `member`'s parent directories, nothing else. Bun's archives hold
two entries, e.g. `bun-linux-x64/` and `bun-linux-x64/bun`. A second file, another name
or any other directory is rejected.

Table for 1.4.5 (checked 2026-11-25 against the downloaded archives with `sha256sum -c`
and `unzip -l`; the two `darwin` rows on 2026-11-27 with `sha256sum -c` against the
signed `SHASUMS256.txt` and `unzip -Z1`):

| Target | Archive | SHA256 | Member |
|---|---|---|---|
| `linux-x64` | `bun-linux-x64.zip` | `94559b3b528995a49452f9f2404cec74f2efd7d06e0a000a8cd214b02c3666eb` | `bun-linux-x64/bun` |
| `linux-x64-baseline` | `bun-linux-x64-baseline.zip` | `dcb23a18a1c2fff12d57bcef696dbbb42eb67fde29f43816ecb595459a24c463` | `bun-linux-x64-baseline/bun` |
| `linux-aarch64` | `bun-linux-aarch64.zip` | `18656a3bf0ea5641f5796ae4213b75255579a70a0fded2f337933785568cdf84` | `bun-linux-aarch64/bun` |
| `darwin-x64` | `bun-darwin-x64.zip` | `a4972e778cce4b6a194d7d289f326aa61576d71d80b7a53e9da2f3739566e5fd` | `bun-darwin-x64/bun` |
| `darwin-aarch64` | `bun-darwin-aarch64.zip` | `b5d6bc2e13caf14e57c89661e89efd073ff16165b41bfe43882616410609cd10` | `bun-darwin-aarch64/bun` |
| `windows-x64` | `bun-windows-x64.zip` | `815ab45ec7f549abf87e6869584b506eab088e24225683957b7e150b47d6de30` | `bun-windows-x64/bun.exe` |
| `windows-x64-baseline` | `bun-windows-x64-baseline.zip` | `3c081c73865e7a3453a9d514cc2ba3d699880621bcf67bb17241ff5194cb1d4b` | `bun-windows-x64-baseline/bun.exe` |

## Bun's release signing key

Bun signs `SHASUMS256.txt` of every release as a cleartext signature,
`SHASUMS256.txt.asc`. The trust anchor is the full fingerprint:

```
pub   ed25519 2023-01-25 [SC]
      F3DC C08A 8572 C074 9B3E  1888 8EAB 4D40 A7B2 2B59
uid   Robobun <robobun@oven.sh>
sub   cv25519 2023-01-25 [E]
      8CDF 8ECA BE81 CE3F 32AC  0472 36FA 8E87 7B80 AB05
```

**Origin.** The armored key below is the one Bun's own Docker images inline to verify
releases: `dockerhub/debian/Dockerfile` in `oven-sh/bun` at commit
`2e321d89067f623e648fb933daed375dc9e68bca` (main, 2026-11-25), fetched on 2026-11-25
with `gh api 'repos/oven-sh/bun/contents/dockerhub/debian/Dockerfile?ref=2e321d89067f623e648fb933daed375dc9e68bca'`.
The `alpine`, `debian-slim` and `distroless` Dockerfiles at that commit carry a
byte-identical block, and each asserts the signer
`F3DCC08A8572C0749B3E18888EAB4D40A7B22B59`. The key was inlined in commit `c7b06d94bac1`
(2026-10-04); before that the same Dockerfiles fetched this fingerprint from
keys.openpgp.org (seen at `14c23cc42952`, 2024-04-04). Cross-check: keys.openpgp.org
(`/vks/v1/by-fingerprint/F3DCC08A8572C0749B3E18888EAB4D40A7B22B59`, fetched
2026-11-25) serves the same key and UID.

```
-----BEGIN PGP PUBLIC KEY BLOCK-----

mDMEY9GQFhYJKwYBBAHaRw8BAQdAkppAqaXl0RkROz6NfdvlwYd2UuUVfHLk2NNY
IzEdnT+0GVJvYm9idW4gPHJvYm9idW5Ab3Zlbi5zaD6IkwQTFgoAOxYhBPPcwIqF
csB0mz4YiI6rTUCnsitZBQJj0ZAWAhsDBQsJCAcCAiICBhUKCQgLAgQWAgMBAh4H
AheAAAoJEI6rTUCnsitZ96UBAMvwCLD6Ud1RZkpvvnGUU+idHt2hcNmYU2d0XxDI
HQ0rAQCA9VFOtjZefQkfhDzgIgnEEdSFXaMiyY+D+LP8awNMCrg4BGPRkBYSCisG
AQQBl1UBBQEBB0BpfePYSOEx8PihYkNXjlK5YT89CGHjEK5etleaB9i6OwMBCAeI
eAQYFgoAIBYhBPPcwIqFcsB0mz4YiI6rTUCnsitZBQJj0ZAWAhsMAAoJEI6rTUCn
sitZvhAA/j4SQxOCLheRG86A2181WAP4qLS1qxSw+fCf28DgiPfbAQCL0kcel+M9
qbRIlMnwn6TwlQgN9w1qqlSnA9CbKXT9Aw==
=dGV6
-----END PGP PUBLIC KEY BLOCK-----
```

Verified versions:

| Version | Signature made | Verified |
|---|---|---|
| 1.4.5 | 2026-11-19 08:48:42 UTC, good signature by `F3DCC08A8572C0749B3E18888EAB4D40A7B22B59` | 2026-11-25, GnuPG 2.4.7, throwaway `GNUPGHOME`; again 2026-11-27 for the `darwin` rows (same signature date and signer, GnuPG 2.4.7, throwaway `GNUPGHOME`, the commands below) |

## Adding a version

ADR 0005. Downloads are untrusted data: each release goes into its own new, empty
directory under `.dev/` (gitignored); never use your own keyring.

```sh
v=1.4.6                                   # the version to add
d=.dev/release/bun-v$v
mkdir -p .dev/release && mkdir "$d"       # fails if it exists: must be new and empty
base=https://github.com/oven-sh/bun/releases/download/bun-v$v
curl -fsSL --proto '=https' -o "$d/SHASUMS256.txt.asc" "$base/SHASUMS256.txt.asc"
for t in linux-x64 linux-x64-baseline linux-aarch64 darwin-x64 darwin-x64-baseline darwin-aarch64 windows-x64 windows-x64-baseline; do
  curl -fsSL --proto '=https' -o "$d/bun-$t.zip" "$base/bun-$t.zip"
done

export GNUPGHOME="$(mktemp -d "$PWD/.dev/gnupg.XXXXXX")"   # mode 700, empty
sed -n '/^-----BEGIN PGP PUBLIC KEY BLOCK-----$/,/^-----END PGP PUBLIC KEY BLOCK-----$/p' \
  bootstrap/README.md | gpg --batch --import
gpg --batch --assert-signer F3DCC08A8572C0749B3E18888EAB4D40A7B22B59 \
  --verify --output "$d.verified.txt" "$d/SHASUMS256.txt.asc"   # must exit 0

(cd "$d" && grep -E '  bun-(linux-x64|linux-x64-baseline|linux-aarch64|darwin-x64|darwin-x64-baseline|darwin-aarch64|windows-x64|windows-x64-baseline)\.zip$' \
  "../bun-v$v.verified.txt" | sha256sum -c -)                  # eight OK
for t in linux-x64 linux-x64-baseline linux-aarch64 darwin-x64 darwin-x64-baseline darwin-aarch64 windows-x64 windows-x64-baseline; do
  unzip -Z1 "$d/bun-$t.zip"                                     # the member and its directory
done
for os in linux darwin windows; do                              # x64 against baseline, per OS
  m=bun; if [ "$os" = windows ]; then m=bun.exe; fi
  unzip -p "$d/bun-$os-x64.zip" "bun-$os-x64/$m" >"$d/x64.bin"
  unzip -p "$d/bun-$os-x64-baseline.zip" "bun-$os-x64-baseline/$m" >"$d/baseline.bin"
  cmp "$d/x64.bin" "$d/baseline.bin" && echo "$os: x64 and baseline identical"
  rm -f "$d/x64.bin" "$d/baseline.bin"
done
gpgconf --kill all; rm -rf "$GNUPGHOME"; unset GNUPGHOME
```

- Take the checksums only from gpg's `--output` (the signed text). Do not download
  `SHASUMS256.txt` next to the `.asc`: gpg then warns "not a detached signature" and
  exits 1.
- `gpg` warns that the key "is not certified with a trusted signature": expected in a
  throwaway home. `--assert-signer` with the full fingerprint is the check; a good
  signature from any other key fails it.
- A bad signature, a fingerprint mismatch or a checksum mismatch stops the addition.
- The `cmp` loop decides how much the slot-first choice on x64 may cost (below, "POSIX
  starter: targets" and "Windows starter"): a CPU without AVX2 runs an existing
  `linux-x64` or `windows-x64` slot. While x64 and baseline are byte-identical, as in
  1.4.5, that is harmless; once `cmp` reports a difference for an OS, say so in the
  commit and in the targets section. `darwin-x64-baseline` is downloaded only for this
  comparison; it is no target.
- Add the entry to `versions.json`, extend the verified-versions table above, render the
  starters for the new version and run the scenario suite against them. Regenerate the
  template with `render-template.ts`: it embeds every version of the table. The commit names
  the verification (signer fingerprint, signature date, GnuPG version).

## Pin block

Each starter carries exactly one pin block. Both starters carry it byte for byte
identical: every line is a `#` comment, which is a comment in `sh` and in PowerShell.
The block is the only thing that selects the Bun version and the archive.

Format:

```
# >>> getty-bun pin: generated, do not edit >>>
# version <version>
# platforms <platform> [<platform>...]
# target <target> <archive> <sha256> <member>
# <<< getty-bun pin <<<
```

- The first and last lines are fixed marker lines, exactly as shown.
- The second line is the version line. Then, only when the consumer declares its
  platforms (`render-pin.ts --platforms`, `vars.bun_platforms`), one platforms line:
  each of `linux`, `darwin`, `windows` at most once, at least one, in the declared
  order. Then one target line per target, in this order: `linux-x64`,
  `linux-x64-baseline`, `linux-aarch64`, `darwin-x64`, `darwin-aarch64`, `windows-x64`,
  `windows-x64-baseline`. Ten lines in all, eleven with the platforms line.
- A starter whose platform the platforms line does not list does nothing: `run`,
  `run-ready` and `ensure` exit 0 with nothing on stdout and one `getty-bun: ` line on
  stderr, without detecting the target or touching the store; `status` prints
  `{"pin":"<version>","target":null,"slot":null,"state":"undeclared"}` and exits 0.
  `getty-bun.sh` is `linux` or `darwin` (`uname -s` `Linux`, `Darwin`; any other system
  is its lower-cased `uname -s`, so it is undeclared too); under Git Bash it forwards
  before reading the pin, so `getty-bun.ps1` decides as `windows`. The usage, `GETTY_HOME`,
  `GETTY_BUN_LOCK_WAIT` and pin checks come first and still fail with exit 1. Without a
  platforms line every platform is declared.
- Fields are separated by one space; no leading or trailing spaces; lines end in LF; the
  block is pure ASCII. The field values are the table's, with the shapes the render
  enforces: `<version>` matches `^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$`, `<archive>`
  is a plain `.zip` name, `<sha256>` is 64 lowercase hex digits, `<member>` is a relative
  `/`-path of plain segments. None contains a space.
- The block appears once per file. Place it near the top of the starter, before any code,
  so the starter's scan ends early.

Example, version 1.4.5:

```
# >>> getty-bun pin: generated, do not edit >>>
# version 1.4.5
# target linux-x64 bun-linux-x64.zip 94559b3b528995a49452f9f2404cec74f2efd7d06e0a000a8cd214b02c3666eb bun-linux-x64/bun
# target linux-x64-baseline bun-linux-x64-baseline.zip dcb23a18a1c2fff12d57bcef696dbbb42eb67fde29f43816ecb595459a24c463 bun-linux-x64-baseline/bun
# target linux-aarch64 bun-linux-aarch64.zip 18656a3bf0ea5641f5796ae4213b75255579a70a0fded2f337933785568cdf84 bun-linux-aarch64/bun
# target darwin-x64 bun-darwin-x64.zip a4972e778cce4b6a194d7d289f326aa61576d71d80b7a53e9da2f3739566e5fd bun-darwin-x64/bun
# target darwin-aarch64 bun-darwin-aarch64.zip b5d6bc2e13caf14e57c89661e89efd073ff16165b41bfe43882616410609cd10 bun-darwin-aarch64/bun
# target windows-x64 bun-windows-x64.zip 815ab45ec7f549abf87e6869584b506eab088e24225683957b7e150b47d6de30 bun-windows-x64/bun.exe
# target windows-x64-baseline bun-windows-x64-baseline.zip 3c081c73865e7a3453a9d514cc2ba3d699880621bcf67bb17241ff5194cb1d4b bun-windows-x64-baseline/bun.exe
# <<< getty-bun pin <<<
```

With `--platforms linux,darwin` the line `# platforms linux darwin` follows the version
line.

**Reading it in a starter.** Read the starter's own file line by line; from the begin
marker on, take the line starting with `# version `, the line starting with
`# platforms ` if there is one, and the line starting with
`# target <detected target> ` (with the trailing space, so `linux-x64` does not match
`linux-x64-baseline`); stop at the end marker. Compare whole lines and prefixes as
plain strings, never as regular expressions or after trimming. Split the target line's
rest on single spaces into archive, SHA256 and member. A missing block, a missing
version line or a missing target line is a starter failure (one `getty-bun: ` line,
exit 1), never a fallback. The fast path needs only the version line; the target line
is needed for install.

- `sh`: one `while IFS= read -r line` loop over the file with `case` on the exact
  strings; it keeps the target lines and picks the detected target's line after the
  target is known (the x64 choice looks at the slots, which needs the version); no
  subprocess. A loop of this shape parsed the 1.4.5 block under `dash` in
  about 3 ms per run, process start included.
- PowerShell: `[System.IO.File]::ReadAllLines($PSCommandPath)`, exact comparison
  (`-ceq`, `StartsWith(..., [StringComparison]::Ordinal)`), `.Split(' ')`. Not
  `-match` (regex) and not `Select-String`.

## Render CLI: `render-pin.ts`

```
bun bootstrap/render-pin.ts --table FILE --version V [--platforms P,...] FILE...
bun bootstrap/render-pin.ts --table FILE --version V [--platforms P,...] --check FILE...
```

Runs on Bun at development and CI time; no dependencies, never on a user machine.

- Without `--check`: replaces everything from the begin marker line to the end marker
  line, inclusive, in each `FILE` with a fresh block for version `V` from `--table`.
  Everything outside the block stays byte for byte. A file already up to date is not
  rewritten. Nothing on stdout.
- With `--check`: changes nothing; exits 1 when any `FILE` differs from a fresh render,
  with one `getty-bun: ` stderr line per differing file. For a consumer's CI: the version
  is the consumer's `package.json` `gettyBun.bunVersion`.
- `--table` takes any path, so tests render with a fixture table and a fake version.
- `--platforms` takes a comma-separated list of `linux`, `darwin`, `windows` (each at
  most once, at least one) and adds the platforms line; without it the block has none.
  For a consumer's CI: the list is `package.json` `gettyBun.platforms`, in its order.
- Options may come in any order; every other argument is a `FILE`, which therefore must
  not begin with `-`.

| Exit | When |
|---|---|
| 0 | Every `FILE` rendered (or, with `--check`, equal to a fresh render) |
| 1 | Anything else, with one stderr line beginning `getty-bun: `; never 2 |

Failures, each one line; all but a write error are found before any file is written:

- usage (missing `--table`, `--version` or `FILE`, unknown option, `--platforms` twice)
- `platforms: unknown platform "<p>"`, `platforms: <p> is listed twice`,
  `platforms: at least one of linux, darwin, windows is needed`
- table unreadable or not JSON (`cannot read table <path>: ENOENT`)
- `version <V> is not in table <path>`
- a target missing or unknown, or a field of the wrong shape, naming version and target
- `<file>: pin block markers not found`, `more than one pin block`,
  `end marker before begin marker` (a file with CRLF line endings has no marker lines)
- `cannot read file <path>`, `cannot write file <path>`

Only the selected version's entry is validated.

## Template render: `render-template.ts`

```
bun bootstrap/render-template.ts [--check] [--nunjucks DIR]
```

Writes `skills/getty-bun-install/bootstrap/getty-bun.sh.njk` and `getty-bun.ps1.njk`
from `getty-bun.sh`, `getty-bun.ps1` and `versions.json` (fixed paths), exec bit taken
from the starter, and copies `getty-bun.cmd` byte for byte, exec bit included, to
`skills/getty-bun-install/bootstrap/getty-bun.cmd`: it holds no pin, and skilletor
copies a file without `.njk` byte for byte (skilletor's `references/templates.md`,
"Rendering"), so the template needs no nunjucks quoting for it. Each `.njk` is the starter in nunjucks `{% raw %}` regions, its pin
block replaced by a lookup of `vars.bun_version` in a table of the rendered pin block of
every version (keys `"pin <version>"`: no `Object.prototype` member has a space). A
missing `vars.bun_version` or one not in the table calls the undefined function
`vars_bun_version_is_missing_or_not_in_the_getty_bun_install_version_table`, so the
render fails with that name in the message (skilletor renders with
`throwOnUndefined`, which alone would only catch printing an undefined value). Each
version's block is split after its version line; there, `vars.bun_platforms` (optional, a
list) renders the platforms line as `render-pin.ts --platforms` does, and a value that is
not a non-empty list of unique `linux`, `darwin`, `windows` (an unknown or repeated name,
an empty list, a string, `null`) calls the undefined function
`vars_bun_platforms_must_be_a_list_of_unique_linux_darwin_windows` and fails the render.
Without `vars.bun_platforms` the block is the one without the line. A starter
that contains a nunjucks raw tag cannot be quoted and fails the generation. Every
version is validated as `render-pin.ts` validates the selected one.

- `--check`: writes nothing; exit 1 when a `.njk` differs from a fresh generation (text
  or exec bit), or the copy of `getty-bun.cmd` from `bootstrap/getty-bun.cmd` (bytes or
  exec bit). The gate against drift between `bootstrap/` and the template.
- `--nunjucks DIR`: a nunjucks package directory (skilletor uses nunjucks `^3.2.4`; the
  repository has no nunjucks dependency, so install it in a scratch directory under
  `.dev/`). After generating or checking, renders each `.njk` as skilletor does
  (`autoescape: false`, `throwOnUndefined: true`, context `{ vars }`) and fails unless
  every table version renders byte for byte to the starter with that version's pin
  block, the starter's own pin renders to the starter file itself, `bun_platforms`
  `["linux"]`, `["linux", "darwin"]` and `["windows", "darwin", "linux"]` render to the
  block with that platforms line, `vars` without `bun_version`, with `0.0.0-unknown` and
  with `constructor` fail with the first name above, and `bun_platforms` `[]`, `["bsd"]`,
  `["linux", "linux"]`, `["Linux"]`, `"linux"` and `null` fail with the second.

```sh
mkdir -p .dev/njk && (cd .dev/njk && echo '{"private":true}' >package.json && ../harness/bun add nunjucks@3.2.4)
.dev/harness/bun bootstrap/render-template.ts --check --nunjucks .dev/njk/node_modules/nunjucks
```

Exit 0 when everything holds; otherwise 1 with one `getty-bun: ` stderr line per finding.

## Launcher

The user launcher `getty-bun` is a command on PATH for callers without a consumer root:
skill scripts and a tool's bundle run by hand
([ADR 0017](../docs/adr/0017-user-launcher-on-path.md)). Plugins keep their committed
starters; nothing in a plugin changes. The POSIX side comes first; Windows follows in
"Windows launcher".

### Launcher mode in `getty-bun.sh`

The launcher is `getty-bun.sh` itself, with one line changed: `launcher_release=` (empty
in every starter, so a starter takes no launcher branch) becomes
`launcher_release=<release>`, `package.json`'s `version` at the render. Pin block, install,
lock, slot, Bun flags and the variable cleanup with its `GETTY_BUN_ORIG_*` copies are the
starter's code; the launcher carries the pin of the repository's starter at its release
and nothing selects another. The launcher-mode code is part of every plugin's starter
through the `getty-bun-install` template, unused there.

```
getty-bun <file> [args...]   run <file> as run runs an entry
getty-bun status             as the starter's status
getty-bun ensure             as the starter's ensure
getty-bun --version          getty-bun <release> bun <pin>, on stdout, exit 0
getty-bun --help             the usage, on stdout, exit 0
```

- The first argument is a file when it contains `/` or `\` or ends in `.js`; otherwise it
  is a word. A file is relative to the working directory or absolute (never to a consumer
  root; no consumer root is computed). One that is not a readable regular file fails with
  `getty-bun: <file> is not a readable regular file`, exit 1, before anything is read,
  locked, staged or downloaded. Otherwise the call is `run` with the file's absolute path
  (`$PWD/<file>` for a relative one) as the entry: Bun sees an absolute
  `process.argv[1]`, and a file name beginning with `-` cannot become a Bun flag.
- No argument or any other word, `run`, `run-ready` and `run-mcp` included, is
  `getty-bun: usage: getty-bun <file> [args...] | status | ensure | --version | --help`,
  exit 1; `run-mcp` never turns into the stub server in the launcher. Extra arguments
  after a word are the same usage line.
- `status` and `ensure` are the starter's, output and exit codes included; the launcher
  and a plugin pinned to the same Bun share the slot and its lock.
- Under Git Bash, MSYS2 and Cygwin the launcher forwards as the starter does, to the
  PowerShell launcher beside it instead of `getty-bun.ps1`: its file name is the one
  constant `launcher_ps1` in `getty-bun.sh` (`getty-bun-launcher.ps1`, which `install.ps1`
  writes beside it). An absolute POSIX file argument (`/c/...`) is converted with
  `cygpath -w` first; a relative one, and every other argument, passes unchanged.

### Install: `install.sh`

```sh
curl -fsSL https://github.com/Getty/agent-bun-runtime/releases/latest/download/install.sh | sh
```

`install.sh` at the repository root carries the launcher in a quoted here-document, so the
one download is all it needs; it runs from a function call on its last line, so a
download cut short runs nothing, and it reads nothing from stdin, which is the script
itself. `GETTY_HOME` as in the starters (absolute; default `$HOME/.getty`). It:

1. exits 1 with one line naming `install.ps1` under Git Bash, MSYS2 and Cygwin (`uname -s`
   as the starter matches it, or `MSYSTEM` when there is no `uname`), writing nothing;
2. writes the launcher to `<GETTY_HOME>/bin/.getty-bun.<pid>.tmp`, mode 755, and renames
   it over `<GETTY_HOME>/bin/getty-bun`, replacing a previous launcher (a directory there
   fails, left alone);
3. puts it on PATH: nothing more when `<GETTY_HOME>/bin` is on `PATH`; else, when
   `$HOME/.local/bin` is on `PATH`, a symbolic link `~/.local/bin/getty-bun` to the
   launcher (one that already points there is kept; any other file or link there is left
   alone and named in one `getty-bun: ` line, exit 1, the launcher already written); else
   it prints `export PATH="<GETTY_HOME>/bin:$PATH"` for the shell's startup file and
   edits nothing.

It does not install Bun: the first `getty-bun <file>` or `getty-bun ensure` does. Output
is a few lines on stdout, failures one `getty-bun: ` line on stderr with exit 1; the last
line names what to run next (`getty-bun status`, in a new shell where PATH must change).
An older `install.sh` replaces a newer launcher. Uninstall: remove
`<GETTY_HOME>/bin/getty-bun` and the `~/.local/bin/getty-bun` link or the startup-file line;
the slots stay, shared with plugins.

### Windows launcher

`install.ps1` writes three files into `<GETTY_HOME>\bin`:

| File | Found by | What it is |
|---|---|---|
| `getty-bun.cmd` | `cmd.exe`, PowerShell (`PATHEXT`) | runs the PowerShell launcher, CRLF |
| `getty-bun-launcher.ps1` | nothing on its own | `getty-bun.ps1` in launcher mode |
| `getty-bun` | Git Bash, MSYS2, Cygwin | the sh launcher, which forwards to the `.ps1` |

Launcher mode in `getty-bun.ps1` is switched on as in `getty-bun.sh`: one line,
`$launcherRelease = ''` in every starter, becomes `$launcherRelease = '<release>'` in the
generated copy. The words, the file rule, the usage line and the
`<file> is not a readable regular file` line are the POSIX launcher's (above), checked at
the top of `Invoke-GettyBun` before the variable cleanup, any read of `GETTY_HOME` or any
lock. A file is resolved with `[System.IO.Path]::GetFullPath` against the process's working
directory, which is the one Bun inherits; it must exist as a file (`File.Exists` is false for
a directory) and open for reading. Then the call is `run` with that absolute path as the
entry and no consumer root: same lock, slot, Bun flags, variable cleanup and
`GETTY_BUN_ORIG_*` copies, the `CreateNoWindow` start of `bun.exe` with the raw stdin and
stdout copies, the job object, the entry's exit code. `run-mcp` is the usage line here, not
the starter's "not supported" line. Arguments are read as the starter reads them (after
`-File`, k51), so the starter's limits hold: no lone `-` and nothing beginning with `-:`.

`getty-bun.cmd` is a plain batch file, no polyglot (the extensionless `getty-bun` serves
the POSIX shells). The lines `cmd.exe` runs:

```bat
@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "GETTY_BUN_CMD_DIR="
set "ERRORLEVEL="
call :getty_bun_cmd_dir
if not defined GETTY_BUN_CMD_DIR exit /b 1
set "GETTY_BUN_CMD_DIR=" & "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%GETTY_BUN_CMD_DIR%getty-bun-launcher.ps1" %*
exit /b %ERRORLEVEL%
:getty_bun_cmd_dir
if not defined SystemRoot (>&2 echo getty-bun: SystemRoot is not set; getty-bun.cmd runs Windows PowerShell from its System32& exit /b)
if not exist "%~dp0getty-bun.cmd" (>&2 echo getty-bun: getty-bun.cmd cannot tell its own directory; call it as getty-bun, unquoted, or by its full path& exit /b)
if not exist "%~dp0getty-bun-launcher.ps1" (>&2 echo getty-bun: getty-bun-launcher.ps1 is missing beside getty-bun.cmd; run install.ps1 again& exit /b)
set "GETTY_BUN_CMD_DIR=%~dp0"
exit /b
```

followed by `rem` lines naming the release and the pin. Windows PowerShell 5.1 by its
absolute path, as in the polyglot: `cmd.exe` looks for a bare `powershell.exe` in the
working directory first. Why each part:

- *The same bytes in every release.* `cmd.exe` reads a running batch file by name, one line
  at a time, from the byte offset where the previous line ended, so a file replaced while
  PowerShell runs is read on from the old offset. `install.ps1` replaces `getty-bun.cmd`,
  so every line above, up to the last `exit /b`, is a constant of
  `bootstrap/render-launcher.ts` with nothing from `package.json` or the pin in it, and the
  comments that do carry them come after it: a reinstall while a launcher runs leaves
  `exit /b` at the offset `cmd.exe` resumes at. A release that changes these lines moves
  that offset, and a `.cmd` running across that one update can read mid-line (a
  `cmd.exe` error, exit 9009 instead of the entry's code). (Derived from users' reports of
  `cmd.exe` re-reading a running batch file at its saved offset; no documentation cited.
  Executed: the file replaced by a longer release's while an entry ran, the entry's 7 came
  back, CI 48932037826; a release that changes these lines: not checked.)
- *Its own directory.* Started by a quoted bare name (`"getty-bun" x.js`) from another
  directory, `cmd.exe` gives `%~dp0` in the main body the working directory, a known
  `cmd.exe` bug; that would run a `getty-bun-launcher.ps1` lying in the user's project with
  `-ExecutionPolicy Bypass`. In a called label (`call :getty_bun_cmd_dir`) `cmd.exe`
  computes the batch file's path again and `%~dp0` names its real directory (documented by
  users as the workaround, Microsoft Q&A "how to get my own path in a batch file";
  executed, CI 48932037826: called as `"getty-bun"` and `"getty-bun.cmd"` it found its own
  directory, and the decoy did not run). Should that fail too, the subroutine fails
  closed: it sets `GETTY_BUN_CMD_DIR` only when `getty-bun.cmd` and
  `getty-bun-launcher.ps1` are both in that directory, else one `getty-bun: ` line and
  exit 1. What stays: a directory holding
  both files, which a bare `getty-bun` in `cmd.exe` would run anyway (`cmd.exe` looks in
  the working directory first).
- *No variable left behind.* `setlocal` restores a `GETTY_BUN_CMD_DIR` of the caller's
  after the run; on the PowerShell line the variable is cleared before PowerShell starts
  (`cmd.exe` expands the whole line first), so neither PowerShell nor Bun sees it.
- *Exit code.* `exit /b %ERRORLEVEL%` passes PowerShell's exit code on, as in the
  polyglot (executed there: `cmd.exe /d /c getty-bun.cmd run` and the polyglot rows under
  Windows PowerShell 5.1 and 7 gave the entry's 7, CI 48918366768); for this file, after
  `setlocal`, `call` and the compound PowerShell line, executed too: entry 7 gave 7 and
  entry 0 gave 0 with `ERRORLEVEL=5` in the environment, CI 48932037826 (k115). A bare
  `exit /b` did not: through `cmd.exe` and through PowerShell's bare name, every code came
  back as 0 (executed, CI 48918366768, k115; why inside `cmd.exe`: not established).
  `%ERRORLEVEL%` reads a variable named `ERRORLEVEL` from the
  environment instead, where one is set, so the file clears that variable first, before
  PowerShell starts: neither PowerShell nor Bun sees one. Not after PowerShell: a
  successful `set` in a `.cmd` file resets the `ERRORLEVEL` to 0 (documented by SS64,
  "ERRORLEVEL"; not checked on Windows).
- *`EnableExtensions`.* `call :label`, `exit /b`, `%~dp0`, `if defined` and a dynamic
  `%ERRORLEVEL%` need `cmd.exe`'s command extensions. They are on by default; `cmd /e:off`
  turns them off and takes precedence over the `EnableExtensions` registry value (documented,
  `cmd /?`), and `setlocal EnableExtensions` turns them on "regardless of the setting before
  the setlocal command was run" (documented, Microsoft Learn,
  [setlocal](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/setlocal),
  whose example checks it with `verify other 2>nul` and `if errorlevel 1`), so the file
  turns them on for itself. (Executed under `cmd /e:off`: entry 7 gave 7 and `--version` its
  line, CI 48932037826, `bootstrap/test/launcher.test.ts`, k116.)
- *`DisableDelayedExpansion`.* A `!` in the directory or in the arguments stays a `!`
  under `cmd /v:on` or the `DelayedExpansion` registry value too.
- *`SystemRoot`.* In a batch file an unset `%SystemRoot%` expands to nothing, which would
  make the path `\System32\...\powershell.exe` on the current drive, a directory a
  standard user may be able to create at `C:\` (its default ACL; derived, not checked);
  the subroutine fails with one line and exit 1 instead (executed, CI 48932037826).
- *CRLF.* `install.ps1` writes it with CRLF: `cmd.exe`'s label search (`call :label`)
  is unreliable in an LF-only batch file.

No window: the caller's console process runs `cmd.exe`, which runs PowerShell in the same
console, which starts `bun.exe` with `UseShellExecute = $false` and `CreateNoWindow = $true`
(ADR 0017, "No window on Windows"; source-checked, not checked on a desktop).
`getty-bun.cmd`'s `setlocal EnableExtensions` turns on `cmd.exe`'s command extensions,
which it needs (above).
Limits, all of `cmd.exe`, PowerShell or the caller, not of the launcher, none
checked on Windows unless marked:

- a batch file that calls `getty-bun` must use `call getty-bun ...`, or it does not go on
  after it (any `.cmd` command, `npm` too);
- *AutoRun:* PowerShell starts a `.cmd` as `cmd.exe /c`, without `/d`, so a
  `Command Processor\AutoRun` registry value (`conda init` writes one) runs first; its
  output lands on the launcher's stdout ahead of the script's, and a `cd` in it changes
  the directory a relative file is resolved against (derived from `cmd /?`, as for the
  polyglot);
- *UNC working directory:* with the current directory on `\\server\share\...`, `cmd.exe`
  warns and switches to the Windows directory, so a relative file is looked up there and
  fails with `<file> is not a readable regular file`, and the script's working directory
  is not the caller's (derived from `cmd.exe`'s documented behavior);
- *`SystemRoot` unset:* one `getty-bun: SystemRoot is not set ...` line, exit 1 (above);
- *`%NAME%` in arguments:* `cmd.exe` expands `%NAME%` in `%*` when `NAME` is set, inside
  double quotes too, as with any batch file; `%` cannot be passed literally;
- `cmd.exe` expands `%*` as it reads it: arguments with `&`, `|`, `<`, `>` or `^` reach it
  quoted from cmd and from PowerShell only when they also hold a blank (PowerShell quotes
  only those), as with any batch file. So from PowerShell an argument without a blank
  reaches `cmd.exe` unquoted and runs as `cmd.exe` syntax: `getty-bun x.js 'a&calc'`
  starts `calc`. Never pass untrusted text as arguments to a bare `getty-bun` from
  PowerShell; pass data through a file or stdin (derived, not checked);
- *embedded double quotes:* PowerShell passes arguments to a `.cmd` the legacy way (pwsh
  7.3 and later too, `PSNativeCommandArgumentPassing`), so a `"` inside an argument
  reaches `cmd.exe` unescaped and the argument splits or merges with its neighbours;
- *`'--%'` and `'-Command x'` from PowerShell:* through the polyglot's batch side from a
  PowerShell session `'--%'` did not reach the entry and `'-Command x'` arrived as two
  arguments (executed for the polyglot, CI 46031834399 and 46035250753); the same native
  passing applies to `getty-bun.cmd` (derived), and `launcher.test.ts` leaves both out;
- Windows PowerShell 5.1 drops an empty argument (`''`) before it reaches any native
  command, the `.cmd` included;
- *stdin from a PowerShell 5.1 pipeline:* `'text' | getty-bun x.js` in Windows PowerShell
  5.1 encodes the text with `$OutputEncoding` (ASCII by default: non-ASCII becomes `?`)
  before `cmd.exe` gets it; pwsh 7 uses UTF-8; a host that writes the bytes itself is not
  affected;
- *Group Policy:* an execution policy set by Group Policy (`MachinePolicy`, `UserPolicy`)
  overrides `-ExecutionPolicy Bypass` (documented, about_Execution_Policies); if it is
  `AllSigned` or turns scripts off, the unsigned PowerShell launcher does not run;
- Ctrl+C in an interactive `cmd.exe` asks "Terminate batch job (Y/N)?" after PowerShell has
  ended; it does not reach Bun (`CreateNoWindow`, "Windows starter").

Which file a bare `getty-bun` runs: PowerShell runs a `.ps1` before a `.cmd` of the same
base name in the same `PATH` directory, and refuses it under the client default execution
policy `Restricted` (npm's `npm.ps1` error), so the PowerShell launcher has another base
name and a bare `getty-bun` finds only `getty-bun.cmd` through `PATHEXT`. Neither
`cmd.exe` nor PowerShell runs an extensionless file found on `PATH` (they try the name with
each `PATHEXT` extension; npm and VS Code ship the same pair, `npm` and `npm.cmd`, `code`
and `code.cmd`); Git Bash runs only the extensionless `getty-bun` (MSYS adds `.exe`, never
`.cmd`). Evidence: documented only that PowerShell on Windows treats the `PATHEXT`
extensions as executable (about_Command_Precedence, "Run external executables", checked
2026-12-12); the `.ps1` precedence (ADR 0017, npm's `npm.ps1` error) is derived, not
executed. Executed, CI 48932037826, Windows PowerShell 5.1 and pwsh 7 legs: with all three
files in the directory, `Get-Command getty-bun` gives `getty-bun.cmd` and a bare
`getty-bun --version` works under `Restricted` (`bootstrap/test/launcher.test.ts`,
"launcher on Windows", k106, k107); the bare name also runs from `cmd.exe` and Git Bash.

### Install: `install.ps1`

```powershell
irm https://github.com/Getty/agent-bun-runtime/releases/latest/download/install.ps1 | iex
```

Windows PowerShell 5.1 on a .NET Framework that offers no TLS 1.2 by default fails that
`irm`; then add TLS 1.2 to the session first (derived, not checked: the starter adds it
for its own download, "Windows starter", and the one-liner cannot):

```powershell
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072; irm https://github.com/Getty/agent-bun-runtime/releases/latest/download/install.ps1 | iex
```

`install.ps1` at the repository root carries the three files in single-quoted here-strings
(a line of a starter that would end one, `'@` at its start, is carried with a leading `#`
and written back without it), so the one download is all it needs. `iex` runs it as a
string in the caller's session, so everything is one script block (no variable or function
stays behind in the session), a failure never ends the session (`exit 1` only when the file
runs as a script, `-File` or `& .\install.ps1`, told by the script block's file name), and a
download cut short does not parse. Windows PowerShell 5.1 or PowerShell 7, Windows only:
elsewhere one `getty-bun: ` line names `install.sh`. `GETTY_HOME` as in the starter (its
`Get-GettyHome`, copied by the render; default: the user profile's `.getty`). It:

1. writes each file to `<GETTY_HOME>\bin\.<name>.<pid>.tmp` (ASCII; the `.ps1` and the sh
   launcher with LF, the `.cmd` with CRLF) and moves it over a previous one with
   `File.Replace` (a copy over it where `Replace` fails: FAT, some shares), the `.cmd`
   last; a directory there fails, left alone. PowerShell reads the whole `.ps1` launcher
   when it starts, so a running one is not affected; `cmd.exe` re-reads a running
   `getty-bun.cmd`, whose lines up to its last `exit /b` are the same in every release
   ("Windows launcher"); whether a running sh launcher under Git Bash keeps reading its old
   file: not checked;
2. appends `<GETTY_HOME>\bin` to the user `Path` in `HKCU\Environment` when no entry
   names it (an entry matches once environment variables are expanded, quotes and trailing
   backslashes dropped, case ignored): the raw value read with
   `DoNotExpandEnvironmentNames` and written back with its own type, so `REG_EXPAND_SZ`
   stays and `%USERPROFILE%\...` entries stay unexpanded, never through
   `[Environment]::SetEnvironmentVariable(..., 'User')`, which writes the expanded value;
   a missing value is created as `REG_EXPAND_SZ`, any type but a string fails, left alone;
3. after a change, broadcasts `WM_SETTINGCHANGE` "Environment" with `SendMessageTimeout`
   (`SMTO_ABORTIFHUNG`, a 5 s timeout per window, so the whole broadcast can take longer
   when several windows are slow; through `Add-Type`, best effort, no window), so Explorer
   and what it starts from then on see the new `Path`;
4. appends the directory to this session's `$env:Path` when missing.

It does not install Bun. Output: a few lines on the host (`Write-Host`), the last
`Open a new terminal and run: getty-bun status` after a `Path` change, else
`Run next: getty-bun status`; a failure is one `getty-bun: ` line on the host's error
output. It sets `$global:LASTEXITCODE` to 1 after a failure and to 0 after success, so a
caller of `irm ... | iex`, where `$?` stays true and nothing exits, can test it. For tests only, `GETTY_BUN_TEST_PATH_KEY` names a key under `HKCU` (for example
`Software\GettyBunTest\Environment`, created when missing) whose `Path` value is edited
instead of `HKCU\Environment`'s; the broadcast still happens after a change. Uninstall:
remove `getty-bun.cmd`, `getty-bun-launcher.ps1` and `getty-bun` from `<GETTY_HOME>\bin`,
and the `<GETTY_HOME>\bin` entry from the user `Path` (Settings, "Edit environment
variables for your account"); the slots stay, shared with plugins.

Evidence: PowerShell 7.7.1 on Linux x64 (syntax and what runs there, not 5.1, not
Windows): `getty-bun.ps1`, the generated launcher and `install.ps1` parse; the launcher's
words, usage lines and file checks (missing, a directory, unreadable) executed; a run of
the launcher against a planted slot holding a Linux Bun 1.4.5 (`GETTY_HOME` a `\\h`
directory name, `PROCESSOR_ARCHITECTURE=AMD64`): absolute `process.argv[1]` for relative,
`../` and absolute files, arguments with blanks and an empty one, the caller's cwd, stdin
passed, exit code 7, `BUN_OPTIONS` removed and kept as `GETTY_BUN_ORIG_BUN_OPTIONS`; the
same through the sh launcher's Git Bash forwarding with a fake `uname`, `cygpath` and
`powershell.exe`; `install.ps1` off Windows refusing with one line (exit 1 as `-File`, the
session going on under `iex`, nothing left in it); a copy with the Windows check removed
wrote the three files byte for byte as rendered (the `.cmd` with CRLF) and replaced them on
a second run. On Windows, CI 48918366768 (b0e6205) showed a bare `exit /b` returning 0
(k115). CI 48932037826 (9ce2976) passed every row it ran of
`bootstrap/test/install.test.ts` and `bootstrap/test/launcher.test.ts` on the Windows
PowerShell 5.1 and pwsh 7 legs (k106, k107), among them: the `Path` edit in a test key (a
missing value created as `REG_EXPAND_SZ`, `REG_EXPAND_SZ` and `REG_SZ` kept, no duplicate
entry), `$LASTEXITCODE` 1 and 0 under `iex` (the file piped in with `Get-Content -Raw`),
and the bare name through `cmd.exe`, PowerShell and Git Bash. Not checked: whether the
broadcast reaches Explorer (no row looks at it), the `irm` download itself, the copy where
`File.Replace` fails, and, skipped in that run, an unreadable script file, the isolation
row through Git Bash and the `sh` launcher's empty, trailing-colon, embedded-quote and
trailing-backslash arguments; nor a desktop session (windows-developer).

### Render: `render-launcher.ts`

```
bun bootstrap/render-launcher.ts [--check]
```

Writes `install.sh` (mode 755) from `getty-bun.sh` and `install.ps1` (mode 644) from
`getty-bun.ps1` and `getty-bun.sh`, both with `package.json`; `--check` writes nothing and
exits 1 when one differs from a fresh render (bytes or exec bit), the gate against drift.
Every failure is one `getty-bun: ` stderr line and exit 1: a starter without exactly one
`launcher_release=` or `$launcherRelease = ''` line, `getty-bun.sh` without the line
`launcher_ps1=getty-bun-launcher.ps1`, a malformed `package.json` version or pin version
line, two starters pinning different Bun versions, a starter that is not plain ASCII,
holds a carriage return, lacks a final newline, contains the here-document's end line or a
line beginning with `#'@`, or a `getty-bun.ps1` function `install.ps1` copies (`Fail`,
`Get-Cause`, `ConvertTo-OneLine`, `Test-AbsolutePath`, `Get-GettyHome`) that is missing.
The outputs are one list in the script (`OUTPUTS`). The module exports `release()`,
`pinVersion()`, `shLauncher()`, `installSh()`, `psLauncher()`, `cmdLauncher()` (release and
pin as optional parameters, so a test can compare two renders), `psFunction()` and
`installPs1()` for tests.

Evidence: executed on Linux x64 (dash as `sh`, Bun 1.4.5 linux-x64-baseline from a local
fixture mirror): the launcher's words, files and usage lines, `status` equal to the
starter's, `ensure` and runs with relative and absolute files (exit code, stdout, cwd,
`BUN_OPTIONS` removed and kept as `GETTY_BUN_ORIG_BUN_OPTIONS`, a project `bunfig.toml`
preload not loaded), the three PATH cases, `install.sh` read from stdin by dash, bash,
`bash --posix` and BusyBox sh, and the Git Bash forwarding with a fake `uname`, `cygpath`
and `powershell.exe`; `shellcheck` 0.10.0 clean on `install.sh` and on the launcher it
writes. Not checked: macOS, a real Git Bash.

## Slot and receipt

A slot is published once, as a whole directory, by one rename from staging, and never
changed afterwards:

```
<GETTY_HOME>/runtimes/bun/<version>/<target>/
  bin/bun              (bin\bun.exe on Windows)
  receipt.json
```

The installing starter writes `receipt.json` into the staged slot after every check has
passed (archive SHA256, member list, `bun --version`), then renames the slot into place.
Canonical form, the same on every OS: ASCII, LF line endings, two-space indentation, one
key per line, the keys in this order, a final newline. Example (linux-x64-baseline):

```json
{
  "version": "1.4.5",
  "target": "linux-x64-baseline",
  "archiveSha256": "dcb23a18a1c2fff12d57bcef696dbbb42eb67fde29f43816ecb595459a24c463",
  "contractVersion": 1,
  "archive": "bun-linux-x64-baseline.zip",
  "member": "bun-linux-x64-baseline/bun",
  "binarySha256": "f05d28a3862f4b84395c7fa32480b835dd47482e80b7e7a49a115227f0c06083",
  "executable": "bin/bun",
  "verifiedAt": "2026-11-25T10:00:00Z"
}
```

| Key | Value |
|---|---|
| `version` | The pinned Bun version, which `bun --version` reported |
| `target` | The slot's target |
| `archiveSha256` | The pinned SHA256 the downloaded archive matched |
| `contractVersion` | The runtime contract version, the number `1` (contract v0.2 keeps 1) |
| `archive` | The archive file name from the pin |
| `member` | The archive member extracted as the executable |
| `binarySha256` | SHA256 of the extracted executable; recorded for audits, never checked on the fast path |
| `executable` | The executable relative to the slot, with `/`: `bin/bun` or `bin/bun.exe` |
| `verifiedAt` | UTC time of the verification, `YYYY-MM-DDTHH:MM:SSZ` |

**Fast path.** `ready` means: `receipt.json` is a readable regular file, the executable
is a non-empty regular file (executable on POSIX), and the receipt's first three lines
are exactly

```
{
  "version": "<pinned version>",
  "target": "<detected target>",
```

compared as whole strings. That is why the form is fixed: the fast path reads three
lines, parses no JSON, hashes nothing and never starts Bun. No slot at all is `missing`;
anything else (other values, another layout, a missing executable) is `mismatch`, which
fails closed with the slot path and leaves the slot untouched. Other readers parse the
receipt as JSON and ignore keys they do not know; a new key goes after `archiveSha256`.

**Limit: a damaged executable.** The fast path does not look inside the executable. A
`bin/bun` that is non-empty but cannot run (overwritten with zeros or other bytes,
truncated, another architecture) passes as `ready`, and `run` then ends with whatever
the kernel and the shell make of it, not a `getty-bun: ` line. For a file the kernel
refuses to execute, `dash` exits 126 ("Exec format error"), while `busybox sh` runs the
file as a shell script and exits with what that gives: 0 for zeros, 2 for a syntax
error, 127 for an unknown command (executed with `dash` 0.5.12 and BusyBox 1.37.0). An
empty `bin/bun`, which both shells would "run" with exit 0, is a `mismatch`. Checking the ELF header with shell builtins is not sound:
`read` stops only at a newline and reads one byte per system call, and the first newline
in the 1.4.5 binaries is at byte 4240 (x64) and 2416 (aarch64), which costs about 10 ms
per hook (`dash` 13 ms, `busybox` 10 ms, measured on linux-x64-baseline); a damaged file
without newlines takes minutes (a 10 MB zero file: 25 s under `dash`). Repair: remove
the slot directory; the next call installs it again.

## Install lock and `.installing`

`runtimes/bun/.locks/<version>/<target>/` holds `.install.lock`, the permanent backing
file of the OS lock, and while an install runs, `.installing`. The lock holder writes
`.installing` after taking the lock (complete temporary file, then rename in the same
directory) and removes it before releasing the lock, on success and on every failure.
It is diagnostics for a waiter that times out, which names it in its message; it never
grants or proves ownership and no starter deletes a lock because of it.

```json
{
  "schemaVersion": 1,
  "pid": 12345,
  "processName": "sh",
  "processStartToken": "boot:<boot id>/start-ticks:<n>",
  "installId": "<staging directory name>",
  "environmentId": "<hostname>/linux/uid-<uid>",
  "requestedVersion": "1.4.5",
  "target": "linux-x64-baseline"
}
```

`pid` and `processName` are the starter's own. `processStartToken` and `environmentId`
are `null` when the OS does not provide them; the values above are the POSIX starter's
(from `/proc`), and the Windows starter defines its own for these two fields. The lock
is released before Bun starts, so an entry never inherits it.

A holder stopped by a signal it can handle (HUP, INT, TERM) removes `.installing` and its
staging directory. One killed outright with SIGKILL leaves `.installing` behind (the next
holder overwrites it); its staging directory goes too while a download or a package tool
runs, since the watchdog beside that job (below, "Download") stops the job, waits up to
5 s for it and removes the starter's own staging directory, never `.installing` and never
`.downloads`. A SIGKILL of the starter's whole process group, which ends the watchdog with
it, or a power loss leaves both behind, the stale staging directory with the distribution
fallback's package, lists or dnf metadata in it when one ran (`unzip/`: 23 MB 4 s into
apt's private update, 125 MB 22 s into dnf on `almalinux:8`; below, "Without an extractor
or fetcher"), until the next install of the same version and target by a 0.3.3 or later
starter removes it.

### Staging per target (from 0.3.3, k64)

Each install stages in its own directory
`runtimes/bun/.staging/<version>/<target>/<id>/` (the target's staging directory, beside
`.locks/<version>/<target>/` and `.downloads/<version>/<target>/`), on the slots'
filesystem. Both starters, the same rules:

- **Under the target's lock only.** After taking the lock and re-checking the slot (ready
  or mismatching: no cleanup, no staging), the holder removes the target's whole staging
  directory `.staging/<version>/<target>/` with one recursive delete of that path, then
  creates it again and its own `<id>/` in it. Every entry there is stale: an install
  stages only while it holds that lock, and the holder's own entry does not exist yet.
- **Only that path.** The path is built by the starter from `GETTY_HOME`, the pin's
  version and the target, never a glob or a listing (`rm -rf -- "$staging_root"` in
  `getty-bun.sh`; `[System.IO.Directory]::Delete($stagingRoot, $true)`, else
  `[System.IO.File]::Delete` for a file, in `getty-bun.ps1`). A symlink at that path is
  removed, never followed; on Windows a junction or directory symlink too, which
  `Directory.Delete` removes without recursing into it (.NET Framework and .NET alike;
  executed on the Windows test machine, Windows PowerShell 5.1 and pwsh 7, 2026-12-09, a probe of the two
  calls: a junction, a directory symlink, a dangling junction and a file at the path
  went, the link target's files stayed; a junction inside the directory went unfollowed,
  but that pass threw and left the emptied directory for the next holder). That holds for
  the last component only: a symlink or junction at `.staging` or `.staging/<version>` is
  followed, in both starters, since `rm -rf` and `Directory.Delete` resolve the parent
  components of the path like any other call (derived, not executed). Another target's or
  another version's staging directory is never touched, nor `.staging/` itself.
- **Silent.** A delete that fails (a file in use, a permission) is ignored: what stays
  goes with a later holder, and the install goes on; only creating the own `<id>/` can
  fail the install, as before.
- **Not on the fast path.** A ready slot, `run-ready` and `run-mcp` read no staging
  directory and delete nothing; a leftover stays until the next install of its target by
  a 0.3.3 or later starter.
- **The directories stay.** `.staging/<version>/<target>/` stays, empty, after an install,
  like the lock and download directories; only the `<id>/` entries come and go. (Removing
  the empty `<version>/` would race with another target's `mkdir` of its own directory
  in it.)
- **Earlier layout.** Starters before 0.3.3 staged in `.staging/<id>/` (`getty-bun.sh`:
  8 characters from `mktemp`; `getty-bun.ps1`: 11 from `GetRandomFileName`). Those entries
  are not removed: an older starter on the same `GETTY_HOME` may be installing into one
  under the lock of any version and target, and the entry does not say which. They are safe to delete by hand while no install runs; a published slot never
  refers to one, and with the install's time limit (below, "Download") one older than the
  lock wait plus 330 s belongs to no running install.
- **Stages no later install removes.** A stage `.staging/<version>/<target>/<id>/` of an
  aborted install goes only with the next install of that version and target by a 0.3.3
  or later starter. Without one it stays, for example: when a starter before 0.3.3 on the
  same `GETTY_HOME` publishes that slot instead (seen on the Windows test machine with a
  mixed `GETTY_HOME`); when the sibling target's slot is published instead (`-x64` and
  `-baseline`, or `darwin-x64` and `darwin-aarch64` with a shared `GETTY_HOME`), which the
  fast path then takes; when the plugin goes away and no install follows; and in the
  previous version's directory after a pin bump. Depending on where the install stopped,
  such a stage can hold the verified archive (about 54 MB for Bun 1.4.5 on `windows-x64`)
  and part or all of the extracted binary (up to about 115 MB more), or on Linux the
  distribution fallback's `unzip/` directory. Like the earlier
  layout's entries, it is safe to delete by hand while no install runs; a published slot
  never refers to one.

## Starting Bun: no project configuration

A hook runs with the user's project as its working directory, and the starter keeps that
directory (the SDK reports it as `process.cwd()`). Bun would read the project's
`bunfig.toml` (`preload` runs code before the entry, `[define]` rewrites the entry's
code), its `.env`, `.env.local` and `.env.<NODE_ENV>`, and flags from `BUN_OPTIONS`
(`--preload` included, even past `--config`). Other variables in the hook's environment
load code or move it outside the plugin, and `--config` does not touch them:
`BUN_INSPECT_PRELOAD` adds a preload, `BUN_INSPECT` and `BUN_INSPECT_CONNECT_TO` start the
debugger, whose client evaluates code, `NODE_PATH` resolves bare specifiers outside the
plugin, `NODE_COMPILE_CACHE` and `BUN_RUNTIME_TRANSPILER_CACHE_PATH` pick cache
directories whose entries Bun restores as code, and `BUN_INTERNAL_WEBVIEW_HOST` (macOS)
turns the process into a webview host that never runs the entry. So the starters run the
entry as

```
<slot>/bin/bun --no-install --config=<empty file> --no-env-file <root>/<entry> [args...]
```

and the staging probe as `bun --config=<empty file> --no-env-file --version`, each with
`BUN_OPTIONS`, `BUN_INSPECT_PRELOAD`, `BUN_INSPECT`, `BUN_INSPECT_CONNECT_TO`, `NODE_PATH`,
`NODE_COMPILE_CACHE` and `BUN_INTERNAL_WEBVIEW_HOST` removed from Bun's environment, so
the entry does not see them either, and `BUN_RUNTIME_TRANSPILER_CACHE_PATH` set to `0`
(k46): removing it would let Bun pick its default cache directory, and Bun writes a
`.pile` per transpiled non-bundled entry into the user's cache. `0` turns that cache off;
a bundle built with `--target=bun` (`// @bun`) is not cached either way. (Bun 1.4.5
linux-x64, executed 2026-11-27 with `getty-bun.sh`: a 320 KB `.ts` entry run through
the starter with the variable set to a directory and `XDG_CACHE_HOME` and `HOME` empty
wrote nothing; the same Bun with the same flags and no variable wrote
`$XDG_CACHE_HOME/bun/@t@/<hash>.pile`.)
`getty-bun.sh` uses `/dev/null` as the empty file: it exists on every POSIX system and
needs nothing created. `getty-bun.ps1` has no `/dev/null` (and `NUL` is not checked), so
it keeps one empty file for all versions at `<GETTY_HOME>\runtimes\bun\.config\bunfig.toml`,
created by `run` and `ensure` with an atomic rename when it is missing; a file with
content or a directory at that path fails with exit 1 and is left alone. `status`
creates nothing. A `--config` file that does not exist makes Bun exit 1, which a
caller cannot tell from an entry's exit 1, so the file must exist. Under Git Bash the sh
starter removes these variables before it forwards to PowerShell; `getty-bun.ps1` removes
them from its own process environment once, at the start, and never edits the child's
environment block (.NET rebuilds that block and throws on names that differ only in case,
such as `Path` and `PATH`). The scenarios in `bootstrap/test/hostile-cwd.test.ts` and the
gate check all of this on every CI leg, Windows PowerShell 5.1 and pwsh included (all
16 jobs green in CI run 45905322296; the run before it failed on pwsh, which shows the
k40 checks ran there). (Bun 1.4.5 linux-x64:
executed; without these, a project `preload`, a `[define]`, `.env`, `.env.local` and a
`BUN_OPTIONS` preload all reached the entry; with them none did. k40, same platform: the
suite removes all seven other variables and checks that none reaches the entry. Its
controls ran a raw Bun with these flags: a `BUN_INSPECT_PRELOAD` module ran before the
entry, `NODE_PATH` resolved a bare specifier outside the plugin, and `NODE_COMPILE_CACHE`
and `BUN_RUNTIME_TRANSPILER_CACHE_PATH` made Bun write to the chosen directories (that
Bun restores those entries as code is source-checked at `bun-v1.4.5`). The debugger
effect was executed only by a raw probe outside the suite: `BUN_INSPECT` opened a
listener, `BUN_INSPECT_CONNECT_TO` dialled `tcp://` and `unix://` addresses; a
`BUN_INSPECT` value with `?wait=1` held the process until a debugger attached, which
holds a hook until the host's timeout. `BUN_INTERNAL_WEBVIEW_HOST` is source-checked
only (macOS). The variables kept are in the table below; loader variables such as
`LD_PRELOAD` are not Bun's and out of scope.
`bun --version` ignores a project `bunfig.toml` and a `BUN_OPTIONS` preload, but
`BUN_OPTIONS=--help` replaced its output and failed the install. `~/.bunfig.toml`, `$XDG_CONFIG_HOME/.bunfig.toml`, a
`bunfig.toml` in the parent directory and `NODE_OPTIONS=--require` had no effect on a file
run. A bundle built with `bun build --target=bun` (marked `// @bun`) is not rewritten by a
project's `[define]`; a plain entry is.)

The cleanup reaches the whole process tree below the starter: whatever the entry starts
(`node`, `npm`, another Bun) inherits the cleaned environment, so it loses the user's
`NODE_PATH` and `NODE_COMPILE_CACHE`, and debugging an entry with `BUN_INSPECT` through the
starter does not work; run the slot's Bun by hand for that (k47).

The user's values are not lost (ADR 0014): before the cleanup the outermost starter copies
every one of the eight variables above that is set (`BUN_RUNTIME_TRANSPILER_CACHE_PATH`
included) into an exported `GETTY_BUN_ORIG_<name>` and sets `GETTY_BUN_ENV_SAVED=1`. A
starter that finds the marker set (a nested one, or `getty-bun.ps1` forwarded to from
`getty-bun.sh` under Git Bash) saves nothing. Bun reads none of these names. The SDK's
`restoreUserEnv(env)` turns them back into the user's environment for a program the entry
starts. `getty-bun.sh` keeps an empty value; on Windows an empty variable is an unset one.
`bootstrap/test/user-env.test.ts` checks what the entry sees.

**Case variants on Windows (k37).** Bun 1.4.5 on Windows reads these names in any case,
and one Windows environment can hold several case variants side by side (`BUN_OPTIONS` and
`bun_options`, set from Git Bash, MSYS or Cygwin), while one removal by name takes only the
first match. So `getty-bun.ps1` removes every case variant of `BUN_OPTIONS`,
`BUN_INSPECT_PRELOAD`, `BUN_INSPECT`, `BUN_INSPECT_CONNECT_TO`, `NODE_PATH`,
`NODE_COMPILE_CACHE`, `BUN_INTERNAL_WEBVIEW_HOST` and `BUN_RUNTIME_TRANSPILER_CACHE_PATH`,
the last before it sets it to `0`, which alone would leave the other variants beside it.
`GETTY_BUN_ORIG_<name>` keeps only the variant Windows returns first for the name; the
others are not saved (`getty-bun.ps1:978-983`). `getty-bun.sh` needs none of this: POSIX
names are case-sensitive and Bun reads the exact ones. (Executed on the Windows test machine, Windows 11
build 26300, Windows PowerShell 5.1.26100 and pwsh 7, `bootstrap/test/env-case.test.ts`
(Windows legs): two and three case variants of `BUN_OPTIONS`, each a `--preload`, and of
`BUN_RUNTIME_TRANSPILER_CACHE_PATH`; without the change a preload ran and the entry saw
the caller's cache value. The other six names go through the same loop: source-checked.)

Variables Bun reads that the starters keep, because they load no code (k40, k48):

| Variable | Bun 1.4.5 source | Verdict |
|---|---|---|
| `NODE_OPTIONS` | | Bun ignores it for a file run (`--require` in it had no effect, executed above) |
| `XDG_CACHE_HOME`, `HOME` | | The user's own directories; with the transpiler cache at `0` the entry writes no cache there |
| `NODE_CHANNEL_FD` | | An IPC descriptor from a parent; loads no code |
| `NODE_DISABLE_COMPILE_CACHE` | `src/bun_core/env_var.rs:188`; `src/jsc/NodeCompileCache.rs:292-312` (start-up), `:334-346` (`module.enableCompileCache()`) | Harmless: only switches the compile cache off; it never loads or writes anything |
| `NODE_COMPILE_CACHE_PORTABLE` | `src/bun_core/env_var.rs:186`; `src/jsc/NodeCompileCache.rs:285-288` | Harmless: only makes cache keys relative to the cache directory. It acts only on a cache that is on, and with `NODE_COMPILE_CACHE` removed only the entry itself can turn one on (`module.enableCompileCache()`), in a directory it chooses |
| `BUN_JSC_*` | `src/jsc/bindings/ZigGlobalObject.cpp:305-307`, `:385-403`; `src/jsc/lib.rs:552-563` | Harmless for isolation: each sets one JavaScriptCore option (JIT tiers, GC, profiling, diagnostics), applied before any code runs; none loads code. A user's debugging switch: `BUN_JSC_samplingProfilerPath` with `BUN_JSC_useSamplingProfiler=1` writes a profile into the named directory at exit, and an unknown option name makes Bun exit 1 with its own `error: invalid JSC environment variable` before the entry runs, which a caller cannot tell from an entry's exit 1. `bun --version`, the staging probe, ignores them |

(Source-checked at tag `bun-v1.4.5`, commit `a7733435cf40`, in a sparse clone of
`oven-sh/bun`'s `src/`, 2026-11-27; the JavaScriptCore option list itself, in Bun's WebKit
fork, was not read. Executed 2026-11-27 with Bun 1.4.5 linux-x64-baseline, same commit,
the starter's flags: `BUN_JSC_noSuchOption=1` exit 1 with that error and the entry not
run, `--version` with it 1.4.5 and exit 0; `BUN_JSC_useJIT=0` ran the entry; the sampling
profiler wrote `SamplingProfile.*.txt` into the named directory; with
`NODE_DISABLE_COMPILE_CACHE=1` `module.enableCompileCache(<dir>)` returned status 3,
"Disabled by NODE_DISABLE_COMPILE_CACHE", and wrote nothing; `NODE_COMPILE_CACHE_PORTABLE=1`
ran the entry unchanged.)

## POSIX starter: tools

`getty-bun.sh` runs under any POSIX `sh` (tested with `dash` and `busybox sh`; under
`busybox sh` BusyBox's own `unzip` is never the extractor, so an install under Debian's
`busybox-static`, whose applets run before `PATH`, takes `bsdtar`, `python3` or the
distribution's `unzip` package, as the `unzip` row below says) on Linux and macOS. The
fast path uses only shell builtins and `uname`, plus `sed` on Linux x64
while neither x64 slot exists and `/usr/sbin/sysctl` on an x64 macOS while neither
darwin slot exists (below, "POSIX starter: targets"); `run-mcp` adds `sleep` while it waits and `awk` for its stub
(below, "`run-mcp`"). An install also needs, on `PATH`:

| Tool | Requirement |
|---|---|
| `flock` (Linux) | util-linux `flock`: the starter uses `-w` (bounded wait) and `-E` (timeout exit code) |
| `perl` (macOS) | The Perl macOS ships (`/usr/bin/perl`, which `/usr/bin/shasum` runs on too), with the core modules `Fcntl` and `Time::HiRes` |
| `unzip`, or else `bsdtar`, or else `python3`, or else the distribution's `unzip` package | The extractor: the first usable of three on `PATH` (card `k77`), else Info-ZIP `unzip` from the distribution's own package (below, "Without an extractor or fetcher"). Info-ZIP `unzip` lists with `-Z1` and extracts with `-p`; it counts only when `unzip -v` without an archive exits 0 and prints a banner naming Info-ZIP, which BusyBox's `unzip` does not (it has no `-v`: usage, exit 1). Up to 0.3.0 the probe was `unzip -Z1` without an archive, which RHEL 8's `unzip` 6.0-48.el8 ends with `zipfile probably corrupt (segmentation violation)`, exit 3, although it lists and extracts archives (executed 2026-12-06 in `almalinux:8`). Else `bsdtar` (libarchive) with `-tf` and `-xOf`. Else `python3` with its `zipfile` module, run as `python3 -I`; it counts only when `python3 -I -c 'import zipfile,zlib,shutil'` succeeds, which Debian's `python3-minimal` alone does not (no `shutil`), so such a `python3` gets the line naming the candidates before any download. It needs Python 3.4 or later (not checked: `-I` is new in 3.4 according to Python's documentation; executed only with 3.13), so neither a `zipfile.py` in the hook's working directory nor a `PYTHON*` variable reaches it. `unzip` and `bsdtar` run without the caller's `UNZIP`, `UNZIPOPT`, `ZIPINFO`, `ZIPINFOOPT`, `TAR_READER_OPTIONS` and `TAR_WRITER_OPTIONS` (unset in a subshell, so the entry still gets them): through them an option would reach the extractor, for example `ZIPINFO=-x …` or `UNZIP=-x <member>` (the install fails), `UNZIP=-aa` (the binary is converted as text and crashes) or `TAR_READER_OPTIONS=zip:hdrcharset=…` (names decoded otherwise) (executed 2026-12-05, `bootstrap/test/extractors.test.ts`; the list comes from Info-ZIP's usage and bsdtar 3.7.4's strings, `TAPE` does not matter with `-f`). Before any of them reads it, the archive must begin with the zip signature `PK\003\004` (checked with `od`), since `bsdtar` would also read tar, cpio and other formats. Each prints a control character in a name escaped (`^J`, `\n`), so a name never spans two lines and the archive check ("Archive contents", above) is the same for all three, with one difference left: in an archive marked as made on FAT, `bsdtar` reads a `\` in a name as `/`, where `unzip` and `python3` refuse the name (the review's probe; the pinned SHA256 is checked first, so a pinned Bun archive never gets there) (executed 2026-12-05, `bootstrap/test/extractors.test.ts`: `unzip` 6.00 and Python 3.13 on Debian 13, `bsdtar` 3.7.4 in `debian:trixie-slim`). BusyBox's `unzip` is never used: it has no `-Z1` and no `-v`, and its `-l` drops a leading `../` or `/` from a name and prints control characters as `?`, so the check could not see such a name (executed, BusyBox 1.37.0). With none of the three and no package of the distribution, an install fails with one `getty-bun: ` line naming them. A BusyBox built to prefer its applets (Debian's `busybox-static` 1.37.0) runs its own `unzip` before `PATH` when it is the `sh`: that applet fails the probe, so the starter goes on to `bsdtar` or `python3` and never reaches an Info-ZIP `unzip` on `PATH`; with neither, it takes the distribution's `unzip` package (below), whose binary it runs by absolute path, so the applet does not shadow it, and only where that is not possible does the install fail with that line although `unzip` is installed (executed 2026-12-05 in `debian:trixie-slim` with `busybox-static` 1.37.0 as `sh`: with `python3` the install succeeds, without it failed up to 0.3.0; with the package fallback it succeeds without `python3` too, the review's run of 2026-12-06, exit 0 in 23 s; card `k60`, where its `uname` applet likewise runs before the suite's fake `uname`). The fast path needs none of them |
| `curl`, or else `wget` | `curl` with `-q` (no `~/.curlrc`); GNU Wget 1.16 or later with `--no-config` (no wgetrc). A `wget` counts only when `wget --no-config --version` exits 0: BusyBox's `wget` (Alpine's) has no `--no-config` (`unrecognized option`, exit 1; executed, BusyBox 1.37.0 on Debian and in `alpine:3`) and is never used, so without curl it gets the line below instead of a failed download (from 0.3.1; `bootstrap/test/distro-unzip.test.ts`) |
| `sha256sum`, or else `shasum` | coreutils `sha256sum`, or Perl's `shasum -a 256` |
| `mktemp`, `mkdir`, `mv`, `rm`, `chmod`, `date`, `id`, `tr`, `cat`, `od`, `sleep`, `kill` | coreutils (tested) or the macOS base system (not checked); `mktemp` needs `-d` with a template |

Neither fetcher reads its configuration files, so a `~/.curlrc` or `~/.wgetrc` cannot
change the download; a proxy comes from the usual environment variables (`https_proxy`,
`no_proxy`). A missing tool fails before anything is written, with one `getty-bun: `
line naming it; a tool of the wrong kind fails at the step that uses it, also with one
line.

### Without an extractor or fetcher

The starter never installs into the system. Without `curl` or `wget`, or without any
extractor, its one `getty-bun: ` line ends with the complete command that installs the
missing packages on this distribution, `sudo ` before each part unless the user is root
(`id -u`). Each command works in a fresh container (executed 2026-12-06 as root in
`debian:trixie-slim`, `ubuntu:24.04`, `fedora:latest` (45),
`opensuse/leap`, `opensuse/tumbleweed`, `archlinux`, `alpine:3`); ack-doctor passes the
line on as it is and offers the command:

| `/etc/os-release` (`ID`, then each word of `ID_LIKE`; else `/usr/lib/os-release`) | Command |
|---|---|
| `debian`, `ubuntu` | `apt-get update && apt-get install -y <packages>`: a fresh container has no package lists, and `apt-get install` alone fails there (`Unable to locate package`) |
| `fedora`, `rhel`, `centos` | `dnf install -y <packages>` (dnf fetches its metadata itself); `yum install -y <packages>` where there is no `dnf` but a `yum` (RHEL and CentOS 7, Amazon Linux 2) |
| `opensuse*`, `suse`, `sles` | `zypper install -y <packages>` (zypper refreshes itself) |
| `arch` | `pacman -Syu --noconfirm <packages>`: `pacman -S` fails in a fresh `archlinux` container (`database file for 'extra' does not exist`), and `-Sy` without `-u` is a partial upgrade, which Arch does not support |
| `alpine` | `apk add <packages>` (apk loads its index itself; unreachable in practice: musl is no target, so the install stops earlier) |

The packages are `curl` without a fetcher, `unzip` without an extractor, `curl unzip`
without both. Elsewhere (macOS, another distribution, no os-release) the line has no
command. The file is read line by line, never sourced.

Without an extractor on `PATH` (and with a fetcher), the apt family (Debian, Ubuntu) and,
for a user other than root, the dnf family (Fedora and the RHEL family: executed on
AlmaLinux 8; RHEL itself with its subscription repositories is not checked) get Info-ZIP
`unzip` from the distribution's own package before the Bun download, without root. It goes
into the install's staging directory under the lock (`runtimes/bun/.staging/<version>/<target>/<id>/unzip/`),
runs from there by absolute path and is removed with the staging directory on every exit,
so the store keeps no `unzip` and the next install fetches it again. The decision, with the
second network source it brings: [ADR 0016](../docs/adr/0016-distribution-unzip-fallback.md).
Each tool runs with `TMPDIR` in the staging directory (apt-get writes a
`clearsigned.message.*` there, else in `/tmp`, each time it reads an `InRelease`, even for
`--print-uris`: strace in `debian:trixie-slim`, 2026-12-06) and in the background under the same
watch as the Bun download (below, "Download"), so a signal the starter handles ends the
install at once with its one line, and 3 s after a `SIGKILL` of the starter no tool runs.
Each tool's limit runs under `timeout --foreground`, which stays in the starter's process
group, so a `SIGKILL` to the whole group ends the tool with the starter (below,
"Signals"). All of it counts against the install's time limit (below, "Download"):

| Distribution | Fetch and unpack | Verification |
|---|---|---|
| `apt` family | `apt-get -qq download unzip` in the staging directory, `dpkg-deb -x` | apt checks the package against the hash in its package lists, which come from the signed `InRelease` (apt's documented behavior; not executed with a tampered package). Every `apt-get` call has `-o Dir::Cache::pkgcache= -o Dir::Cache::srcpkgcache=`: as root apt otherwise writes its binary cache (about 45 MB each) into `/var/cache/apt`, even for `--print-uris` (the review's run, 2026-12-06). With the system's package lists (checked first, under the lock in the staging directory, with `apt-get download --print-uris unzip`: no network, no write, as root too) the download uses them; when that download fails (lists that name a version the mirror no longer has), the starter goes once through private lists as below. Without them (a fresh container, an image whose lists were deleted) it first runs `apt-get -qq -c <staging>/unzip/apt/apt.conf -o Dir::State=<staging>/unzip/apt/state -o Dir::Cache=<staging>/unzip/apt/cache update`, the same signed source as a system update, then the download with the same options: lists, cache and apt's state stay in staging and leave with it, dpkg's status is only read, as root and as any other user. The `-c` file, which apt reads after the system's configuration (so its proxy settings stay), clears `APT::Update::Pre-Invoke`, `Post-Invoke`, `Post-Invoke-Success`, `Post-Invoke-Stats` and `Auth-Failure`: those hooks write outside staging (Debian's Docker images: docker-clean's `rm -f /var/cache/apt/*.bin …`, which as root deletes the system's files; Ubuntu: command-not-found and update-notifier), and `-o` cannot clear a list (executed 2026-12-06 in `debian:trixie-slim` with a marker hook in each of the first three; the other two are names from libapt-pkg's strings, the review's, not executed). `timeout --foreground` (coreutils) bounds the update to 120 s and the download to 60 s; a timeout ends in the line `… (apt-get update into private package lists failed: timed out after 120 s)`. The lists decide, not the update's exit code: an update whose third-party source fails ends with 100 although the distribution's lists arrived, and the install goes on; one that reaches no mirror only warns and exits 0, and when its lists still have no `unzip`, the line names apt's first warning (`… failed: W: Failed to fetch …`) |
| `dnf` family, not as root | `dnf -q download --destdir=… unzip`, at most 240 s, less when the install's time limit leaves less than 240 + 60 s (dnf gets the time left minus 60 s, so Bun's download keeps 60 s), and not at all below 60 s (the line then names the limit and the command), with `--setopt=` `cachedir`, `system_cachedir`, `persistdir` and `logdir` in the staging directory and `countme=0` (so neither `~/.cache`, `~/.local/state/dnf5.log` nor a repository's `countme` state outside staging grows), then `rpmkeys --checksig --define '_pkgverify_level signature'`, `rpm2archive` and `tar -xz`. dnf 4 (RHEL 8 and 9) needs the `download` command from `dnf-plugins-core`: `rockylinux:9` has none, and the install ends with the line `(dnf download unzip failed: No such command: download. …)` and the command (the review's run, 2026-12-06). dnf 4 as a user also keeps its locks in `/var/tmp/dnf-<user>-<random>/locks/<sha1>/`, one per directory it locks (the SHA-1 of the path: `cachedir`, `persistdir`, `logdir`), whatever `cachedir` says, and leaves them behind; on every exit (after a `SIGKILL` its watchdog does, once dnf has ended or after 5 s) the starter removes the `locks/<sha1>/` of its own three staging paths from every such directory, then `locks/` and the directory with `rmdir` only, and only those this run created: one that was there before, which dnf reuses, keeps its other entries, and one that another dnf of the same user is using is never emptied. Without `sha1sum` it removes no lock entry, only empty directories | dnf's repository checksums, then the package's signature against the keys in the rpm database: `rpmkeys --checksig` must exit 0 with `_pkgverify_level` set to `signature`. Without that define rpm 4.14.3 (`almalinux:8`) passes a package that has no signature on its digests alone (`digests OK`, exit 0; the review's run); with it the same package fails (`digests SIGNATURES NOT OK`, exit 1) and a signed one passes. rpm 6.1 (`fedora:latest`) refuses an unsigned package either way. Executed with the probe's `unsigned` mode (below) on both; earlier in `fedora:latest`: exit 1 for an empty key database and for a changed byte |

Either way the unpacked `usr/bin/unzip` must pass the same probe as an `unzip` on `PATH`
(`-v` naming Info-ZIP), and the archive check is the same. A step that fails ends the
install with one line naming the step and the first line of its message, and the
command above.

**Root on the dnf family** gets no fallback, only the line with `dnf install -y unzip`,
which root can run. With the fallback allowed and `persistdir` and `countme=0` in staging,
dnf as root still wrote `/var/cache/dnf/packages.db` (2.8 MB, `almalinux:8`), and
`rpmkeys --checksig` alone opens rpm's database for writing: `/var/lib/rpm/__db.001` to
`__db.003` appear on RHEL 8, `rpmdb.sqlite-shm` and `-wal` change on Fedora 45 (executed
2026-12-06 with the probe below and a starter without the root check).

**What stays outside `GETTY_HOME`** (the probe below, a snapshot of `/` before and after,
2026-12-06): nothing on `debian:trixie-slim` and `ubuntu:24.04`, as root and as uid 1000,
with and without the system's package lists, and nothing on `fedora:latest` as uid 1000
or as root (the line only). dnf 4 as a user (`almalinux:8`, `rockylinux:9`) leaves the
changed mtime of `/var/tmp`, where its directory came and went; a `/var/tmp/dnf-<user>-*`
that existed before stays, with only its mtime changed: dnf 4 reused it, and the starter
removed the `locks/<sha1>/` and the `locks/` this run put into it (`almalinux:8` with
`PROBE_DNF_TMP=1`, 2026-12-06).

**Signals** (the probe's `term`, `kill` and `gkill` modes, uid 1000, `debian:trixie-slim`
5 s into the private `apt-get update`, `fedora:latest` 12 s and `almalinux:8` 20 s into
`dnf download`, with the limits under `timeout --foreground`, 2026-12-06). A TERM ends the
starter 0.3 s later with its one line `getty-bun: stopped by a signal before Bun started`
and the staging directory removed; dnf was gone at once, while on Debian one of apt's
methods (`/usr/lib/apt/methods/store`) still ran at once and was gone 3 s later (TERM
reaches `apt-get`, not its methods, which end when `apt-get` has). A `SIGKILL` of the
starter alone: at once only the watchdog (and on Debian the same apt method) still ran,
3 s later nothing, and the watchdog had removed the staging directory and, on
`almalinux:8`, dnf 4's new `/var/tmp` directory (only the mtime of `/var/tmp` changed).
A `SIGKILL` to the starter's whole process group (the way a host may end a hook): no
process ran at once or 3 s later, since `timeout --foreground` keeps the tool in that
group, but with the watchdog gone the staging directory stays (above, "Install lock and
`.installing`": 28 MB on Debian, 34 MB on `fedora:latest`, 128 MB on `almalinux:8`), and
on `almalinux:8` so does dnf 4's `/var/tmp/dnf-<user>-<random>/locks/<sha1>/`. Without
`--foreground`, `timeout` puts the tool into a group of its own, which a group kill
misses (the re-review's measurement).

**Cost** (Docker, uid 1000 unless named, Bun from `file://`, the distribution's real
mirrors): with the system's package lists a few seconds (the package is 170 KiB; the
whole `ensure` 13 to 18 s); without them, through the private update, 21 to 34 s for the
whole `ensure` (`debian:trixie-slim` as root and as uid 1000, `ubuntu:24.04`; at most
31 MB in staging, afterwards no lists, cache or `unzip` in `GETTY_HOME`); `fedora:latest`
(45) 30 to 56 s, because dnf fetches about 89 MB of repository metadata into staging
first; `almalinux:8` 131 to 171 s and 266 MB (171 s with other probes running beside it),
inside dnf's bound of 240 s. A `SessionStart` hook with timeout 600 (skill
`getty-bun-install`) covers the lock wait of 300 s, the fallback and Bun's download: the
install's time limit (below, "Download") ends every install by its start plus the lock
wait plus 270 s, 570 s with the defaults ([docs/plan.md](../docs/plan.md), "Starter
interface"). A dnf that reaches its bound ends the install with
`… (dnf download unzip failed: timed out after 240 s); … install with: sudo dnf install -y unzip`
(or the shorter bound it had), exit 1; each next start tries again from the beginning,
for as long again, since staging went with the install. **A waiter behind a slow holder:**
an install on `almalinux:8` (130 to 240 s of dnf plus Bun's download) can hold the lock
longer than the lock wait of 300 s; the other hooks of the same pin that start meanwhile
fail once with `timed out after 300 s waiting for the install lock …; see …/.installing`,
and the next session finds the slot ready. Other distributions get no such fallback, only
the command. Up to 0.3.0 none of this existed.

**The probe.** `bootstrap/test/distro-unzip-probe.sh <image> <user|root>
[ok|unsigned|term|kill|gkill]` runs the real starter in a fresh container without any
extractor on `PATH` and compares the snapshot of `/`; `gkill` starts the starter under
`setsid` and sends `SIGKILL` to its whole process group. It needs Docker and
`.dev/fixtures`, and is no part of the suite (it pulls images and talks to the
distribution's mirrors); CI's job `distro-unzip-probe` runs it with `fedora:latest` as
uid 1000 (`ok`, `unsigned`) and as root. Exit 0: nothing
outside `GETTY_HOME` changed; 3: something did (listed); 2: a setup error. Its header names
the options (`PROBE_LISTS=keep`, `PROBE_DNF_TMP=1`, `PROBE_NOPASSWD=1`, `PROBE_PREP`,
`PROBE_AFTER`, `PROBE_STARTER`).

## POSIX starter: targets, `run-ready`, download

**Targets.** `uname -s` and `uname -m`, on every call. Linux: `x86_64` -> x64, `aarch64`
or `arm64` -> `linux-aarch64`; no glibc loader but a musl one fails as unsupported. On
x64 the starter takes the first slot that exists of `linux-x64`, then
`linux-x64-baseline`, as `getty-bun.ps1` does on Windows: `ready` runs it, `mismatch`
fails closed, and a mismatching `linux-x64` slot is never skipped for a ready baseline
one. Only when neither exists does it read the CPU: `linux-x64` when the first `flags`
line of `/proc/cpuinfo` lists `avx2` (one `sed` that stops at that line), otherwise or
when it cannot be read `linux-x64-baseline`. `status` with neither slot reports `missing`
and that detected target. macOS (`Darwin`): `arm64` -> `darwin-aarch64`. On `x86_64`
the starter takes the first slot that exists of `darwin-x64`, then `darwin-aarch64`
(from 0.3.3, card `k71`; a mismatching one fails closed, as on Linux); only when neither
exists does it ask `/usr/sbin/sysctl -n sysctl.proc_translated`: `1` (a shell under
Rosetta 2 on Apple silicon) selects `darwin-aarch64`, the binary Bun's own installer picks
there too, anything else `darwin-x64`. Up to 0.3.2 that `sysctl` ran on every call. Any
other system or machine is unsupported (exit 1). (No `sysctl` call with either slot ready,
the call without one: executed on Linux with a faked `Darwin x86_64` `uname` and a
counting `/usr/sbin/sysctl`, `bootstrap/test/darwin-sysctl.test.ts`, dash 0.5.12,
2026-12-09; on macOS: not checked.)

**Limit: slot first on an x86_64 macOS.** As on Linux, the fast path decides by the slots,
not the machine. `darwin-x64` comes first because it runs on both Macs: a shell under
Rosetta 2 that finds a `darwin-x64` slot (a home migrated from an Intel Mac, or shared
with one) runs that Bun translated, slower than the native one, and does not install
`darwin-aarch64` (that Bun 1.4.5's `darwin-x64` build runs under Rosetta 2 follows from
its being the baseline binary, above under "macOS"; not checked). The order does not cover
an Intel Mac whose `GETTY_HOME` is shared with an Apple-silicon Mac (a network or synced
home) and holds only a `darwin-aarch64` slot: it takes that slot, and `run`, `run-ready`
and `ensure` see it as ready, so every `run` fails when the shell cannot `exec` the arm64
Bun ("Bad CPU type in executable"): the shell's own line and its exit code (126 under
bash, macOS's `/bin/sh`), no `getty-bun: ` line (not checked; no Intel Mac here). Removing
that slot once repairs it: the Intel Mac then installs `darwin-x64`, which comes first from
then on, and the Apple-silicon Mac (`uname -m` `arm64`, no slot order) reinstalls its own.
A separate `GETTY_HOME` per Mac avoids it. A guard would need the CPU, which the fast path
reads only through `sysctl`, the fork this order saves.

**Illegal instruction at install.** A CPU can report `avx2` and still not run the AVX2
build (a hypervisor or a masked CPU). When the staging probe of `linux-x64`
(`bun --config=/dev/null --no-env-file --version`) exits 132, 128 plus SIGILL, the
install publishes nothing, removes its staging directory and `.installing`, and closes
the `linux-x64` lock; it then installs `linux-x64-baseline` under that target's own lock
(`.locks/<version>/linux-x64-baseline/`, never both locks at once), with its own
`.downloads/<version>/linux-x64-baseline/` and its own receipt, and `run` starts that
Bun. No line on stderr, as `getty-bun.ps1` on `STATUS_ILLEGAL_INSTRUCTION` ("Windows
starter"). The call's one time limit (lock wait + 270 s, below), set once at its start,
bounds both downloads: the baseline's gets what is left. It does not bound the lock waits:
the baseline's lock wait is again the full `GETTY_BUN_LOCK_WAIT`, so a call whose
baseline lock is held can wait twice, and when it gets that lock with less than 30 s of
the limit left, the baseline's download does not start (the "not started" line, below;
exit 1). (Source-checked: `install` in `getty-bun.sh` calls `set_install_end` once,
`take_lock` waits `$lock_wait`, 2026-12-08.) The `linux-x64` archive was moved into staging
after its checksum and goes with it, so `.downloads` keeps no `.part` of it. A ready
baseline slot ends the retry before its lock; the next call finds it on the fast path
(slot order above). Any other probe failure, and a baseline probe that exits 132, fails
as before ("does not run", nothing published). dash and BusyBox `sh` report a child
killed by a signal on the shell's own stderr (`Illegal instruction`), so the probe's
assignment carries a `2>/dev/null` of its own. A second process that waited on the
`linux-x64` lock downloads and probes `linux-x64` once more before it reaches the
baseline lock, where the ready slot ends its wait. The distribution's unzip, when no
extractor is on `PATH`, lives in the install's staging directory, so every one of these
installs fetches it again: apt or dnf can run twice in one call, and once more in such a
waiter. (Both: source-checked, `install_locked` in `getty-bun.sh`, 2026-12-08; not
executed.) Only the install path falls back; a
`linux-x64` slot already published is taken by the fast path ("Limit: slot first",
below). (The fallback, the silent stderr, no `linux-x64` slot or receipt, empty staging,
the fast path afterwards, and exits 1 and 139 failing without a baseline request:
executed, `bootstrap/test/sigill-fallback.test.ts`, a fixture `bun` that exits 132,
under dash 0.5.12, 2026-12-08. A probe that dies by the signal itself (`kill -ILL $$`):
executed once, a local copy of that test, dash 0.5.12, not in the suite; the shells'
message: dash 0.5.12, bash 5.2.37 and BusyBox 1.37.0. A real CPU that reports AVX2 and
lacks it: not checked.)

**Limit: slot first on a CPU without AVX2.** The fast path never reads the CPU while a
slot exists, so a `linux-x64` slot is taken on a CPU without AVX2 too: a `GETTY_HOME`
shared between machines (a network or synced home), copied from another machine, or
installed while a hypervisor showed AVX2. The same holds for `windows-x64` on Windows
("Windows starter"). In Bun 1.4.5 the `bun` of `linux-x64` and `linux-x64-baseline` is
byte-identical (`cmp`, above under "macOS"), so for this pin both slots run the same
binary and nothing is lost; a later pin whose x64 build needs AVX2 would die there with
an illegal instruction instead of falling back. "Adding a version" compares the two
members per OS for that reason.

Cost on Linux, linux-x64 host with AVX2 (Xeon E5-2680 v4, `dash`, Bun 1.4.5), measured
2026-11-27, N = 20 interleaved, wall clock per call:

| Call | 0.1.0 starter, median | this starter, median |
|---|---:|---:|
| `run` of a one-line entry, slot ready | 34.3 ms | 10.7 ms |
| `status`, slot ready | 27.6 ms | 4.6 ms |
| `status`, no slot (CPU read) | | 8.3 ms |
| the slot's Bun alone, same entry and flags | 6.8 ms | 6.8 ms |

`bootstrap/test/measure-hook.ts 20` on the same host: starter overhead over the bare Bun
28 ms before, 4 ms after (0.1.0 read `/proc/cpuinfo` with a shell `read` loop, one byte
per system call, on every call).

**macOS.** Evidence: source-checked against Apple's and Bun's documentation and the
binaries; macOS itself runs only in CI. No `darwin-x64-baseline` target, for two
reasons. In Bun 1.4.5 `bun-darwin-x64.zip` and `bun-darwin-x64-baseline.zip` carry
byte-identical `bun` executables (98251056 bytes, `cmp` finds no difference; so do
`linux-x64` and `linux-x64-baseline`, 107394952 bytes; executed 2026-11-27 on the
signature-checked archives). And every darwin binary declares macOS 13.0 as its minimum
(`LC_BUILD_VERSION` minos 13.0.0, SDK 26.5, read from the Mach-O headers), whose Intel
Macs (Apple, "macOS Ventura is compatible with these computers", support.apple.com
102861, fetched 2026-11-27: MacBook Pro and iMac 2017 and later, MacBook 2017, MacBook
Air 2018 and later, Mac mini 2018, iMac Pro 2017, Mac Pro 2019) all have Kaby Lake or
newer cores, or Skylake-W and Cascade Lake-W Xeons, all with AVX2 (documented by Intel,
not fetched). A hypervisor that hides AVX2 from a macOS guest, or an unsupported Mac
patched to run macOS 13, is not covered; there the identical binary would behave as the
baseline one does. Bun's `install.sh` (bun.sh/install,
fetched 2026-11-27) still probes AVX2 on `darwin-x64` for pinned older versions and says
current releases alias the name. The lock: macOS ships no `flock(1)`; `/usr/bin/lockf`
runs a command under a lock (it cannot lock the starter's fd 9), and `shlock` decides by
PID, which the lock rules forbid. So `getty-bun.sh` on macOS takes the same `flock(2)`
lock through `perl` on the inherited fd 9, polling every 50 ms with `LOCK_NB` until
`GETTY_BUN_LOCK_WAIT` runs out (exit 3, the same timeout message as with `flock -E 3`);
the lock stays with the open file on fd 9 when perl exits and closes with the install's
command group, before Bun starts. (The perl lock executed on Linux, perl 5.40.1, in a
copy of the starter forced onto it: timeout after 2024 ms with `GETTY_BUN_LOCK_WAIT=2`,
18 ms with 0, three parallel `run`s sharing one download, and mutual exclusion with
`flock(1)` both ways. On macOS: executed, CI 46035250753, the macOS arm64 (`macos-15`)
and x64 (`macos-15-intel`) scenario legs, where the suite's fixture takes the lock through
perl as well: four parallel `ensure` sharing one archive request, a waiter running out
with exit 1 after waiting against a lock the perl fixture holds (`GETTY_BUN_LOCK_WAIT=2`),
a waiter running out against an installing starter and naming its `.installing`, and an
entry running while the test takes the lock without waiting
(`bootstrap/test/scenarios.test.ts`).
Mutual exclusion with `flock(1)` on macOS: not applicable, there is none.)
Hashing: `sha256sum` when on `PATH`, else `shasum -a 256`; no `/proc`: the `.installing`
record has `processStartToken` and `environmentId` `null` there.

**`run-ready <entry> [args...]`.** The x64 slot choice and the checks of `run`. The slot
`ready`: exactly `run`. `missing`: exit 0, nothing on stdout, and on stderr
`getty-bun: Bun <version> <target> is not installed yet (<slot>); run-ready skipped <entry>`;
no lock, no staging, no download. `mismatch`, an invalid environment or an unsupported
target: as `run`, exit 1.

**`run-mcp <entry> [args...]`.** The starter mode for a long-lived stdio (MCP) server,
the line a plugin's MCP server declaration runs; `docs/plan.md`, "Rework after the hub
review", is the spec. Why: Claude Code 2.1.332 blocks an MCP server for about 15 minutes
when it ends before `initialize` completes, by a timeout or by a quick exit, 0 or 1 alike,
and it starts the server in parallel to `SessionStart` (hub probe of 2026-11-27, executed
there, Linux x64; not repeated here).

- Slot `ready` and `<root>/<entry>` a readable regular file: exactly `run`, the same
  `exec`, PID, flags and environment.
- Slot `missing`: no install of its own (no lock, staging or download). It polls the
  slot state about every 0.25 s for at most `GETTY_BUN_MCP_WAIT` seconds (a whole number,
  default 20, below the 30 s both hosts allow a server to start; leading zeros are
  dropped, more than six digits count as 999999) while a `SessionStart` `ensure` installs;
  `ready` within that time: `exec` as above.
- Every other way (still `missing` after the wait, `mismatch`, an invalid `GETTY_HOME`,
  `GETTY_BUN_LOCK_WAIT` or `GETTY_BUN_MCP_WAIT`, a missing or broken pin, an unsupported
  or undeclared platform, a missing entry argument, and with the slot `ready`, after the
  wait too, a `<root>/<entry>` that is no readable regular file, on which Bun would exit 1
  before `initialize`): one `getty-bun: ` line with the reason on stderr, then the
  starter becomes a **stub server**. In this mode every
  failure that would exit 1 elsewhere becomes the stub; the starter's own failure lines
  are the reasons. Under Git Bash, MSYS and Cygwin the starter still forwards to
  `getty-bun.ps1`, which ends `run-mcp` with one line and exit 1 (`k13`); only a failure
  of the forwarding itself (no `getty-bun.ps1`, no `cygpath`, no PowerShell) becomes the
  stub there (source-checked; under Git Bash not executed: MSYS `awk` and its PID and
  signal semantics are not checked). One more exception: with no `awk` on `PATH` (which
  only happens when `uname` is missing too, see the k98 limit below) the starter writes
  its line and ends with exit 1, without a stub (k102).

The stub is POSIX `awk`, started by `exec`, so the host's PID answers; `LC_ALL=C`, and
mawk gets `-W interactive`, without which it reads a pipe in blocks and answers nothing
before end of input. On stdout only JSON-RPC, one message per line, each flushed:

| Message | Answer |
|---|---|
| `initialize` | `protocolVersion` as the client sent it in `params` (`2025-06-18` when it sent none), `capabilities` `{"tools":{}}`, `serverInfo` `{"name":"getty-bun-stub","version":"<pin version, or unknown>"}`, `instructions`: the reason and that the real server is there from the next session |
| `tools/list` | `{"tools":[]}` |
| `tools/call` | `{"content":[]}` (an `mcp_tool` hook then sees no error) |
| `ping` | `{}` |
| any other method with an `id`, `server/discover` included | error `-32601` |
| a notification (no `id`) | nothing |
| a line that is no single JSON object, an `id` that is neither string nor number, a message without `method` (a response) | nothing |

Only the top-level `id` and `method` count: the scan follows depth and strings, so an
`"id"` or `"method"` inside `params`, in any key order and with escaped quotes in the
strings around it, never does. The `id` goes back verbatim, number or string (Claude
Code first sends `server/discover` with `"server-discover-probe-1"`). End of input: exit
0. A signal (HUP, INT, TERM): the stub ends by that signal; during the wait the starter
exits 129, 130 or 143 after at most one 0.25 s poll. The first signal counts, with one
limit: two different signals arriving at the same instant may be handled in signal-number
order, so the exit code is the lower one's (HUP before INT before TERM); with Claude Code's
sequence, INT and TERM about 0.1 s later, the first wins. A
signal the host had set to ignored before the start stays ignored (POSIX: a
non-interactive shell cannot trap it).

Limit: the stub scans each line character by character, so a very long line is slow in
BusyBox `awk`, and likely in the one-true-awk of BSD and macOS: a 10 KB line took 0.016 s,
a 300 KB line 2.8 s in BusyBox 1.37; mawk took 0.57 s for a 4 MB line (reviewer-measured,
Linux x64, 2026-11-27; the one-true-awk not checked). The stub's traffic is a few hundred
bytes per message, so this matters only for a client that sends it large requests.

Evidence: executed 2026-11-27 on Linux x64 with `dash`, `bash`, BusyBox 1.37 `sh` (whose
`exec awk` runs its own awk applet in the same process, so the stub resets the traps
first) and `zsh` as `sh`, with mawk 1.3.4 and BusyBox `awk`: the scenario rows of
`bootstrap/test/run-mcp.test.ts` (sh leg) and transcripts of `server/discover`,
`initialize`, `notifications/initialized`, `tools/list`, `tools/call` with `"id"` and
`"method"` inside the arguments in both key orders, `ping`, an unknown method, garbage
and end of input; TERM, INT and HUP in the stub ended it within 2 ms (exit 143, 130,
129 by the signal), during the wait within about 0.2 s. In CI: executed, CI 46055182446
(on the pre-rebase `dce4797`, now `f3d83b0` on main), `bootstrap/test/run-mcp.test.ts`
on the four POSIX scenario legs: the ready, missing-slot, missing-entry, stub and signal rows on linux-x64 and linux-arm64
with the runner's `awk`, and on `macos-15` and `macos-15-intel` with the runner's `awk`
(the one-true-awk of macOS: source-checked, the runner-image READMEs list no gawk; no CI
step records which awk ran); on all four the stub transcript also under bash and zsh as
`sh`; the BusyBox `sh` rows (transcript, signals in the stub and during the wait) on the
two Linux legs only, where CI installs BusyBox. Not checked: gawk, the timing of a long
line in the one-true-awk (above), and a real host against the stub: not run under a real
host (the hub checks it; its probe used its own sh stub).

**Download.** Under the install lock the archive downloads to
`<GETTY_HOME>/runtimes/bun/.downloads/<version>/<target>/<archive>.part`, resumed when
an earlier install left part of it (`curl -C -`, `wget -c`). A server that ignores the
range starts the file over: curl exits 33 without writing, the starter removes the
`.part` and downloads again; wget restarts by itself. An interrupted install (signal,
SIGKILL, timeout, network error) keeps the `.part`; a checksum mismatch after the
download deletes it before the failure. A verified archive moves into the staging
directory, so a published install leaves the download directory empty. The fetcher runs
in the background with its stdin, stdout and stderr away from the caller's and fd 9
closed; beside it a watchdog subshell checks once a second whether the starter still
exists (`kill -0`) and stops the fetcher when it does not. A signal the starter traps
(HUP, INT, TERM) stops both through the exit cleanup. (Executed 2026-11-27 against a
local mirror sending 64 KiB per 100 ms: after `kill -9` of the starter, `curl` was gone
461 ms later in three runs, and each next install resumed with `Range: bytes=<n>-`;
TERM, INT and HUP ended the starter with exit 1 within 2 ms, no child left, staging and
`.installing` removed, the `.part` kept; resume against a range server, restart against
one without, and the deletion after a checksum mismatch with curl 8.14.1 and GNU Wget
1.25.0.) **Limit:** the watchdog sees a starter that is killed but not yet reaped by its
parent (a zombie) as alive, so the download runs on until its parent reaps it; a host
process that never waits for its children keeps it running (executed with a Python
parent that waited only after six seconds: `curl` stopped 0.5 s after the reap). After a
`SIGKILL` of the starter the watchdog waits up to 5 s for the job to end and then removes
the starter's own staging directory (and, after `dnf download`, its own dnf 4 lock
entries); never `.installing` and never `.downloads`, so the `.part` stays. Where `/proc`
is missing (macOS) it counts the job as ended at once.

**The install's time limit.** Every install, whether a hook or a manual `ensure` or `run`
started it, has until its start plus the lock wait plus 270 s (`GETTY_BUN_LOCK_WAIT`,
default 300: 570 s, 30 s inside the `SessionStart` timeout of 600 s the skill
`getty-bun-install` sets; the 30 s are for the hash, the unpacking, the `--version` probe
and the hook's own start). The clock is `date +%s` (GNU coreutils 9.7 and BusyBox 1.37: executed;
macOS: `bootstrap/test/deadline.test.ts` on CI's two macOS legs, not run yet); without it
there is no limit. A waiter that got the
lock only after the full wait still has 270 s. The distribution fallback above takes its
share first (apt at most 180 s, dnf at most 240 s and never more than the time left minus
60 s); Bun's download gets what is left: curl `--max-time <rest>`, wget under
`timeout --foreground <rest>` (without a `timeout` that takes `--foreground`, wget has no
total bound, only `-T 60`). Besides that the download keeps its other bounds:
`--connect-timeout 30` and `--speed-limit 1024 --speed-time 60` for curl, `-T 60` for wget.
With less than 30 s left the download does not start:
`getty-bun: download of <url> not started: only <n> s left of the install's time limit (lock wait + 270 s); the next start tries again`.
One that reaches the limit ends with
`getty-bun: download of <url> stopped after <n> s at the install's time limit (lock wait + 270 s); the partial file stays and the next start resumes it`
(curl exit 28 or `timeout` exit 124 with the limit reached); both exit 1, and the `.part`
stays for the next start to resume (`bootstrap/test/deadline.test.ts`, with a `date` on
`PATH` that moves the clock). A manual `ensure` gets the same limit: on a slow line it may
take two or more starts to finish a download, each resuming where the last stopped.

## Windows starter

`getty-bun.ps1` runs under Windows PowerShell 5.1 and PowerShell 7, started as

```
powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File <root>\bootstrap\getty-bun.ps1 <command> [args...]
```

It keeps the POSIX starter's commands, `status` keys, exit codes and store layout; the
file stays pure ASCII with LF line endings (5.1 reads a file without BOM in the ANSI
code page). `GETTY_HOME` must be a drive-absolute (`C:\...`, `C:/...`) or UNC path;
unset, it is `<user profile>\.getty`, never `$HOME` (Git Bash sets `HOME` to a
`/c/Users/...` path). The executable is `bin\bun.exe`, the receipt's `executable` is
`bin/bun.exe`. (Commands, keys, exit codes, layout and the rejected relative
`GETTY_HOME`: executed, CI 45572032454, except an empty stdin, see `run`. Pure ASCII: the
static CI job. LF only: executed, CI 45572032454, where 5.1 parsed and ran the LF
checkout (`.gitattributes` `eol=lf`) in the parse step and the scenario jobs on that
image. The 5.1 code page, a UNC `GETTY_HOME` and the unset default: not checked.)

**Evidence.** The labels in this section say what backs a claim. *Executed, CI
45572032454*: the shared scenario suite in CI run 45572032454 (commit `d822139`) on
GitHub's `windows-2025-vs2026` image 20261116.315.1, under Windows PowerShell
5.1.26100.33822 and PowerShell 7.6.10, with Git for Windows' bash 5.3.15 and Defender
real-time protection off. *Source-checked (`getty-bun.ps1:<lines>`)*: read in the
starter at those lines. *A local run with pwsh 7 on Linux, not in CI* adds to a source
check: the Windows worker's local unit tests on PowerShell 7.7.0 on Linux, which are not
in the repository and ran neither on Windows nor under 5.1; such a run is no label of
its own. *Not checked*: nothing has run it.

**Language mode: FullLanguage only.** Under AppLocker or WDAC script enforcement,
PowerShell runs a script the policy does not allow in Constrained Language Mode, which
refuses the .NET calls the starter is made of (method calls on types outside its core
list, `Add-Type`). So the starter needs FullLanguage. It does not check the mode up
front, which would cost every hook: the first refused call throws into the starter's
main `catch`, which reads `$ExecutionContext.SessionState.LanguageMode` before anything
else and, in any mode but FullLanguage, writes `getty-bun: PowerShell runs <script> in
<mode> mode; the starter needs FullLanguage (AppLocker or WDAC script enforcement must
allow this script)` through `Write-Error` and exits 1, for every command: nothing on
stdout, no Bun, lock, staging or download. On FullLanguage the `catch` is not entered,
so the check costs nothing. This rests on one assumption: every path from the top
reaches a refused call before it writes anything or starts Bun. Today the first such
call is `[Environment]::GetCommandLineArgs()` in `Get-Arguments` (a `-File` start),
`[Environment]::GetEnvironmentVariable` at the head of `Invoke-GettyBun` (a call from
another script or session) or `[System.Exception]::new` in `Fail` (a usage error); before
them run only operations on core types and no inner `catch` that could swallow a refusal
(source-checked, `getty-bun.ps1:34`, `:931`, `:978`, `:1094`). A change that puts a write,
a Bun start or such a `catch` ahead of them breaks the assumption;
`bootstrap/test/constrained-language.test.ts` guards it: `run`, `status` and `ensure`,
each with a ready slot planted and on an empty `GETTY_HOME`, exit 1 with a `getty-bun:`
message naming the language mode, no "core types" in it, nothing on stdout, no download
request and, on the empty one, `GETTY_HOME` left empty. (Executed on the Windows test machine,
Windows 11 build 26300, Windows PowerShell 5.1.26100.9818, pwsh 7.6.9 and, after a
system update during the session, 7.6.11, 2026-12-09: that test, in which a FullLanguage
session switches itself to ConstrainedLanguage and calls the starter through `&`; in the
review's run all six cases pass under 5.1 and under 7.6.11, and against the starter
without the check (`57af77b`) all twelve fail: under 5.1 with PowerShell's "Method
invocation is supported only on core types", under 7.6.11 with an `InvalidOperation`
block in ANSI colour. The review's probe in the same way, `run`, `run-ready`, `run-mcp`,
`ensure`, `status`, `exec`, no command and `status` with an extra argument, each with the
calling session's `$ErrorActionPreference` `Continue` and `Stop`, under 5.1 and 7: all
32 exit 1 with nothing on stdout and leave `GETTY_HOME` empty.
A fast-path `run` under 5.1 against the starter without the check, interleaved: medians
from 18 ms faster to 61 ms slower over six rounds of 21 to 25 calls of about 1.1 s each:
noise, as the round that also timed this starter with only the check removed shows (that
copy was 28 ms slower than the one with it). A real
AppLocker or WDAC host, where the session starts constrained and the `-File` script runs
so: not checked.)

**Limit: the message's shape under Constrained Language Mode.** `Write-Error` is the
only way to stderr left there: `[Console]::Error` and `$Host.UI` are refused method
calls, `Write-Warning` lands on stdout, and `$PSStyle` cannot be set. Windows PowerShell
5.1 therefore prints its error block: `<script> : getty-bun: ...`, word-wrapped at the
console width even with stderr redirected, then the `At`, `CategoryInfo` and
`FullyQualifiedErrorId` lines. PowerShell 7 prints `Write-Error: getty-bun: ...` on one
line from `-Command`, called from a script file a `Line |` block ending in the message,
both in ANSI colour even with stderr redirected. (Executed on the Windows test machine as above: the
starter, with the check in its `catch`, through `& <script>` from `-Command`; a probe with the same check through `&`
from a `-File` script. A starter that is itself the `-File` script: not checked.)

**Targets.** `windows-x64` when `IsProcessorFeaturePresent` reports AVX2, otherwise
`windows-x64-baseline`; the check compiles through `Add-Type`, and where that cannot
load (no compiler; Constrained Language Mode ends the starter earlier, above) the answer
is `windows-x64-baseline`. An
x64 Bun whose `--version` probe dies with `STATUS_ILLEGAL_INSTRUCTION` publishes
nothing; the starter then installs `windows-x64-baseline` under that target's own
lock. ARM64 fails as an unsupported target. (The `Add-Type` check and the ARM64 failure,
simulated through `PROCESSOR_ARCHITECTURE`: executed, CI 45572032454; there the check
chose `windows-x64`, logged as `target windows-x64` by both per-hook cost jobs after a
fresh `ensure` (jobs 139060757366 and 139060757556). A real CPU without AVX2: executed
on the Windows test machine, a Xeon E3-1235, under Windows PowerShell 5.1.26100 and pwsh
7.6.11 in the 0.3.3 integration test (k89, 2026-12-09): `IsProcessorFeaturePresent(40)`
answered false, `ensure` installed `windows-x64-baseline` and `run` ran it. Again with
the 0.3.3 starters and an isolated `GETTY_HOME` (k89, 2026-12-10): feature 40 (AVX2)
answered False and 39 (AVX) True under both, and `ensure` under 5.1 downloaded only the
baseline archive, published `windows-x64-baseline` and built `job1-clr4.dll`, in 10.9 s. The
illegal-instruction fallback: source-checked (`getty-bun.ps1:702-719`), a local run with
pwsh 7 on Linux and a fixture probe that exits with that code, not in CI; on a real CPU
that reports AVX2 and cannot run it: not checked.)

**Fast path.** The starter takes the first slot that exists of `windows-x64`, then
`windows-x64-baseline`, without detecting the CPU: `ready` runs it, `mismatch` fails
closed (a damaged `windows-x64` slot is never skipped for a ready baseline slot), and
only when neither exists does it detect the target and install. `status` reports that
slot, or, with neither present, the detected target's. The fast path uses no `Add-Type`
and no cmdlet from a module that 5.1 would have to load (`[type]::new()`, never
`New-Object`); the per-hook CI job measures what that costs. (`ready`, `mismatch` for a
tampered receipt or a missing or empty `bun.exe`, and `missing`: executed, CI
45572032454. The slot order, a mismatching `windows-x64` slot not skipped for a ready
baseline one, and `status` with neither slot: executed, CI 46035250753, the Windows
PowerShell 5.1 and pwsh 7 legs, `bootstrap/test/fast-target.test.ts`, with planted slots.
The own-functions-only rule: source-checked (`getty-bun.ps1:192-227`, `:947-1069`), a
local run with pwsh 7 on Linux, not in CI.)

**Limit: a CPU that loses AVX2.** The fast path does not detect the CPU, so a slot
installed as `windows-x64` stays the first existing slot when the same profile later
runs on a CPU without AVX2 (a VM moved to an older host, a roaming profile). Bun then
dies with an illegal instruction, `run` passes its exit code through as the entry's,
and the fast path has no fallback to `windows-x64-baseline`. The fast path does not set
the error mode either (below), so a Windows Error Reporting dialog may open. Repair:
remove the `windows-x64` slot directory; the next call detects the target and installs
`windows-x64-baseline`. (Not checked.)

**Install bounds.** The download fails when no response arrives within 60 s or less than
60 KiB arrive in a 60 s window, the counterpart of curl's `--speed-limit 1024
--speed-time 60`. The `--version` probe is killed through its process handle after
60 s. During the install the process error mode includes `SEM_FAILCRITICALERRORS` and
`SEM_NOGPFAULTERRORBOX`, which the probes inherit, so a crashing probe ends without a
Windows Error Reporting dialog while the lock is held; the previous mode is restored
before the entry starts. A failed probe is retried once after about 1 s (antivirus may
hold a fresh `bun.exe`), a timed-out one is not; the move of the verified archive into
staging and the rename into the slot are retried for about 10 s on sharing violations. (The download window against a stalling and a
trickling local server, the probe kill and the timed-out probe without retry:
source-checked (`getty-bun.ps1:359-427`, `:513-516`, `:531`), a local run with pwsh 7
on Linux, not in CI. The error-mode calls run, best effort, in every install of CI
45572032454; that they took effect and keep a crash dialog away, the probe retry and the
rename and archive move retries: not checked.)

**Probe after publish: a deliberate difference (k19).** Once the slot is renamed into
place, `getty-bun.ps1` removes `.installing`, releases the lock, removes its staging
directory and runs the same `bun.exe --version` probe (the same flags, bounds and one
retry) on the published `bun.exe`. If that probe does not pass, the call fails with exit
1 and one `getty-bun: ` line naming the executable and saying that the slot stays as
published: nothing is removed or repaired, so the next call takes the fast path and the
failure shows once. The reason is Windows-only: antivirus can hold or quarantine a
`bun.exe` just renamed into the slot, and the probe reports that once, as a starter line,
instead of leaving it to the entry's first start. `getty-bun.sh` deliberately has no such
probe: POSIX has no such hazard to report. (Decided on k19; source-checked,
`getty-bun.ps1:685-691`; a probe that fails after publish: not checked.)

**Lock and `.installing`.** `.install.lock` is opened with `FileShare.None`; a sharing
or lock violation means held and is retried every 200 ms until `GETTY_BUN_LOCK_WAIT`
runs out, any other error fails. The Windows values of the two OS-specific fields:

| Field | Windows value |
|---|---|
| `processStartToken` | `"start-filetime:<n>"`: the starter process's creation time as a UTC FILETIME (100 ns intervals since 1601-01-01) |
| `environmentId` | `"<machine>/windows/<SID>"`: the machine name and the user's SID |

Either is `null` when the starter cannot read it; `processName` is `powershell` or
`pwsh`. (Parallel `ensure`, a waiter whose wait runs out, the `.installing` record and
the lock not leaking into Bun: executed, CI 45572032454.)

**`run`.** Bun starts through `System.Diagnostics.Process` with the entry's arguments
quoted by the `CommandLineToArgvW` rules; stdin and stdout are raw byte copies, stderr
is inherited, and the exit code is Bun's. The starter ends once Bun has ended, even when
the host keeps stdin open. (Executed, CI 45572032454, the open stdin included. An empty
stdin failed there in the test entry's own zero-length `Bun.write` to the stdout pipe,
`EINVAL` from `ftruncate` in Bun 1.4.5, so that case is not shown yet.)

**`run-ready`.** As in `getty-bun.sh`: the fast path's slot choice; a `ready` slot runs
as `run`, `mismatch`, an invalid environment and an unsupported target fail as `run`.
With neither slot present it prints
`getty-bun: Bun <version> <target> is not installed yet (<slot>); run-ready skipped <entry>`
on stderr and exits 0; it takes no lock and writes nothing, not even
`.config\bunfig.toml`. It detects no CPU there: `Add-Type` compiles C# and would cost
every hook that runs before the install, so the line names the first candidate,
`windows-x64`, and its slot, whatever the CPU. On a CPU without AVX2 that slot never
appears: the install there publishes `windows-x64-baseline`, and `status` and the
install name that target, since they detect. (Executed, CI
46035250753, the Windows PowerShell 5.1 and pwsh 7 scenario legs,
`bootstrap/test/run-ready.test.ts`: with no slot the line, exit 0, empty stdout, no
request and no `GETTY_HOME` afterwards, also while another process holds the install
lock; a ready slot runs as `run` with the same streams, exit code and arguments; a
`mismatch` slot, a relative `GETTY_HOME`, ARM64 simulated through
`PROCESSOR_ARCHITECTURE` and no entry argument fail with exit 1 and one line. The line
names `windows-x64` there because the runner's CPU has AVX2. On the Windows test
machine, whose CPU has no AVX2, `run-ready` before the install exited 0 with the line
naming the `...\1.4.5\windows-x64` slot and left no `GETTY_HOME`, `status` then reported
`windows-x64-baseline` as `missing`, and `ensure` installed `windows-x64-baseline`
(executed, k89, 2026-12-10, Windows PowerShell 5.1.26100, the 0.3.3 starters, an
isolated `GETTY_HOME`). The two slot-missing rows of `run-ready.test.ts`, which expect
`windows-x64` on Windows since k86, passed on that machine under `powershell` and
`pwsh`, where they had failed before (executed, k86, `fa31546`).)

**`run-mcp`: not on Windows.** `getty-bun.ps1` knows the command and fails with one
`getty-bun: ` line naming `k13` and exit 1, with or without an entry, before it reads the
environment or the pin: no lock, staging, download or `GETTY_HOME`. MCP servers through
the PowerShell starter, the Git Bash forwarding (which hands `run-mcp` to it unchanged)
included, belong to `k13`. The usage line names the command with "(not on Windows)".
(Executed on Linux with pwsh 7.7 only: the line and exit 1 for `run-mcp`, `run-mcp
server.js` and `run-mcp server.js -x`, no `GETTY_HOME` afterwards. On Windows: executed,
CI 46055182446, the Windows PowerShell 5.1 and pwsh 7 scenario legs,
`bootstrap/test/run-mcp.test.ts`: `run-mcp entries/info.ts` through `-File`, with a
relative `GETTY_HOME`, and through the Git Bash forwarding each ended with exit 1, nothing
on stdout and the one line naming `k13`, nothing created under `GETTY_HOME`; `run-mcp`
without an entry on Windows: not checked.)

**Download and resume.** Under the install lock the archive downloads to
`<GETTY_HOME>\runtimes\bun\.downloads\<version>\<target>\<archive>.part`, in process
through `HttpWebRequest`, so there is no download process to outlive a killed starter.
Bytes already there (an interrupted install's) are asked for with `AddRange(<length>)`:
a `206` whose `Content-Range` starts at that length appends, any other success (a server
that ignores the range, a `file://` mirror) writes the file over, and a `416` leaves it
as it is for the checksum to decide (curl `-C -` treats a `416` alike); a `206` for
another offset deletes the `.part` and fails. A body that ends before its
`Content-Length` (for a `206`, before the `Content-Range` total) fails with one
`getty-bun: ` line, as curl's exit 18 does, and keeps what arrived for the next install's
resume. A failed, stalled or interrupted download keeps the `.part`; a checksum mismatch deletes it before the failure; a verified archive
moves into the staging directory. (A local run with pwsh 7.7.0 on Linux against a local
range server and a test copy of the starter whose pin names a fixture archive, not in
CI: resume from 100 bytes with `Range: bytes=100-`, a restart against a server that
ignores the range, a `416` on a complete `.part`, the deletion after a mismatch for a
junk and an oversize `.part`, a `404` that kept a 50-byte `.part` and the next install
resuming it with `Range: bytes=50-`. The early end of a body: a local run with pwsh 7.7.0
on Linux, not in CI, against a server that closes after 500 of 1024 bytes (`200`) and
after 100 more (`206`): both failed with the `.part` kept (500, then 600 bytes), and the
next call resumed it to 1024; .NET on pwsh 7 raised the early end itself, so the
starter's own byte count was not reached there. On Windows: executed, CI 46035250753, the
Windows PowerShell 5.1 and pwsh 7 scenario legs, `bootstrap/test/resume.test.ts`: a
connection dropped and a body ended early and cleanly, each failing with exit 1, one
line and a clean staging directory, the `.part` kept and the next install asking for the
rest only; the starter ended by `taskkill /T /F` during the download, the `.part` kept and
resumed; a corrupted `.part` (resumed) and an oversize one (no body sent) failing their
checksum and deleted; a server that ignores the range answered by writing the file over;
a complete `.part` answered `416` and published without a second download; a waiter
whose wait runs out creating no `.downloads`. Which of .NET Framework and the starter's
byte count caught the clean early end under 5.1, the `404` that keeps a `.part` and a
`206` for another offset on Windows: not checked.)

**Platforms.** The pin's platforms line declares `windows` for `getty-bun.ps1` and so for
the Git Bash forwarding. Without it, after the usage, `GETTY_HOME`,
`GETTY_BUN_LOCK_WAIT` and pin checks and before the architecture check, `run`,
`run-ready` and `ensure` print
`getty-bun: platform windows is not declared in the pin of <starter> (platforms <list>); <command> skipped[ <entry>]`
on stderr and exit 0, and `status` prints
`{"pin":"<version>","target":null,"slot":null,"state":"undeclared"}`; an ARM64 Windows
therefore exits 0 there too. (Executed, CI 46035250753, the Windows PowerShell 5.1 and
pwsh 7 scenario legs, `bootstrap/test/platforms.test.ts`: on an undeclared platform `run`,
`run-ready` and `ensure` exit 0 with one line and `status` prints the `undeclared` JSON,
with nothing under `GETTY_HOME` and no request, a ready slot does not make it declared,
and with `PROCESSOR_ARCHITECTURE` `ARM64` simulated `ensure`, `run` and `status` exit 0;
a listed platform and no platforms line install and run as before. A real ARM64
Windows: not checked.)

**Transpiler cache.** `getty-bun.ps1` sets `BUN_RUNTIME_TRANSPILER_CACHE_PATH` to `0` in
its own process environment (`SetEnvironmentVariable`), where it removes the other
variables, so the probe and the entry inherit it (k46). (Executed, CI 46035250753, the
Windows PowerShell 5.1 and pwsh 7 scenario legs, `bootstrap/test/hostile-cwd.test.ts`:
after a control in which the slot's Bun, started raw with the starter's flags, writes a
transpiler cache, the starter's installing first run and its fast path write none, the
caller's own cache directory stays empty, and the entry sees `0` with the variable unset,
a directory, `1` or `0` in the caller's environment.)

**Entry arguments.** `-File` hands the arguments after the script path to PowerShell's
parameter binding before the script sees them in `$args`: pwsh 7 splits `-x:foo` into
`-x` and `foo`, makes `-x:` and the next argument one parameter, and drops `--%` (pwsh
7.7.0 on Linux, executed below; Windows PowerShell 5.1: not checked). So the
starter takes its arguments from the process's own argument vector,
`[Environment]::GetCommandLineArgs()`, which that binding does not touch: the arguments
after the first `-File` (or `-f`, `-fi`, `-fil`; with `-`, `--` or `/`) whose next
argument is a path ending in the running script's file name. It reads the vector only when
it is itself the process's `-File` script, which it tells by an empty
`$MyInvocation.Line` and an empty `$MyInvocation.PSCommandPath` (an in-process call shows
its `&` line, `-Command` its command, and a calling script its path; `PSCommandPath` alone
is empty under `-Command` too). Otherwise an outer script of the same name, started with
`-File`, that calls the starter in process would hand it the outer arguments (k70). Both
are properties: `Get-PSCallStack`, which the check used first, loads a module and cost
+86 to +295 ms per fast-path `run-ready` hook against HEAD `56e2b2f` (medians of 21
interleaved runs, two measurements, Windows PowerShell 5.1 and pwsh 7), the properties
+5 to +20 ms (worker and Windows reviewer, two runs each). Executed on the Windows test machine (Windows 11 build 26300, Windows PowerShell
5.1.26100, pwsh 7.6.9), 2026-12-08: true for `-File` direct, through `cmd /c` and nested
in `-Command`, for the polyglot from `cmd`, PowerShell and Git Bash, and for the Git Bash
forwarding; false for `-Command &`, dot-sourced, `-EncodedCommand` and an outer `-File`
script that calls with `&` or dot-sources. A limit, as with the first check: an outer
`-File` script that runs the starter through `[powershell]::Create().AddCommand(…)`
looks like a direct start, so if that outer script is itself named `getty-bun.ps1`, the
starter reads the outer arguments (source-checked and probed on the Windows test machine). Every entry
argument that
`-File` accepts (below), `-x`, `-x:foo`, `-x:`, `--`, `--%`, `-File`, `-Command` and the
empty string included, then reaches the entry unchanged when the starter is started with
`powershell.exe` or `pwsh` `-File` by a program that builds the command line itself (a
host's exec form, Bun, the test suite) and through the Git Bash forwarding (which calls
`-File`, arguments unchanged). The polyglot's batch part passes `%*` to `-File`, so it
hands on what `cmd.exe` received, and the empty string is the exception wherever a
PowerShell session writes the native call: Windows PowerShell 5.1 drops an empty argument
(`''`, `""`) from the command line of any native command, and pwsh 7.3 and later do the
same for a `.cmd` or `.bat`, which their default `PSNativeCommandArgumentPassing`
`Windows` passes the legacy way. So an empty entry argument does not survive the
polyglot's hook line under PowerShell (5.1 or 7), nor a Codex `commandWindows` line in a
Windows PowerShell 5.1 session; under pwsh 7.3 and later it survives the
`commandWindows` call of `powershell.exe -File`. (Documented: `about_Preference_Variables`,
`PSNativeCommandArgumentPassing`, its legacy list and the legacy dropping of empty
strings; for this starter derived, not checked on Windows.) The vector is the process
command line split by the C runtime's rules; a caller that quotes by those rules, as Bun, MSYS and the starter itself do, gets its arguments back.
A starter called any other way (with `&` inside another PowerShell session, from a
`-File` script of any name included, or as pwsh's positional script without `-File`)
falls back to `$args`, with the re-parsing above. In a
PowerShell command line (Codex's `commandWindows` in a PowerShell session, the polyglot's
hook line), `--%` is PowerShell's own stop-parsing token and never reaches the native
call: write `'--%'` (in a `commandWindows` line: not checked on Windows). In the
polyglot's hook line under PowerShell even `'--%'` is lost, and `'-Command x'` arrives
split; that every argument beginning with `-` and containing a blank splits so is derived
from that one case (Polyglot, below). (A local run with pwsh 7.7.0 on Linux, not in CI: the 0.1.0 starter
passed `-x`, `-x`, `foo`, `--`, `-`, `-File`, `-Command`, `a b`, `-x`, `y` for
`-x -x:foo -- - --% -File -Command 'a b' -x: y`; this one passes
`-x`, `-x:foo`, `--`, `-`, `--%`, `-File`, `-Command`, `a b`, `$x`, `-x:`, `y`, `-x:$true`,
`-args` and the empty string as given, `-f` abbreviated works, and `&` inside `-Command`
falls back. On Windows: executed, CI 46031834399 and 46035250753, Windows PowerShell 5.1
and pwsh 7 legs: the list `-x`, `-x:foo`, `--`, `--%`, `-File`, `-Command`, `x`, `-Command x`,
`-NoProfile`, `-ExecutionPolicy`, `Bypass`, `-Verbose`, `-ErrorAction:Stop`, `-Debug`,
the empty string, `-x:`, `c"d` and `e\` reached the entry unchanged, as a whole, each
alone and through the Git Bash forwarding (`bootstrap/test/entry-args.test.ts`); the
same with `--name`, `--name=value` and `--name=a:b` added to the list: executed, CI
46055182446, the same legs and test; the polyglot rows: Polyglot, below. Arguments with
spaces, quotes, a trailing backslash and non-ASCII text: executed, CI 45572032454, before
this change.)

What `-File` rejects: it makes an argument after the script path that begins with `-`
a parameter, and binding can fail on one of them in PowerShell before the starter runs,
with PowerShell's own "argument "name" is not valid" message on stderr and exit 1, not a
`getty-bun: ` line, so no reading of the argument vector can recover it. Which ones
fail depends on the PowerShell version:

- Windows PowerShell 5.1 called directly rejected a lone `-`, both as the last argument
  and followed by another one, and passed `-:foo` with exit 0 (executed, CI 46035250753,
  the 5.1 leg, `bootstrap/test/windows-dash-limit.test.ts`; earlier CI 46027293350 and
  46031834399).
- pwsh 7 called directly passed a lone `-`, last and followed by another argument, and
  rejected `-:foo` (executed, CI 46035250753, the pwsh leg, the same file).
- Through the Git Bash forwarding and through the polyglot (both start 5.1), `- x` failed
  with exit 1 and the binding message: the forwarding on both Windows legs, the polyglot
  from Windows PowerShell 5.1, pwsh 7 and Git Bash (executed, CI 46035250753,
  `windows-dash-limit.test.ts`, `polyglot.test.ts`). A lone last `-` and `-:foo` through
  either: not checked; in CI 46031834399 rows for them exited 0 where 1 was expected, and
  which token passed which path was not determined, so the suite does not assert them.
- A dash followed by nothing but blanks: source-checked only (below), not executed.

So on Windows an entry takes no lone `-` and no argument that begins with `-:`. The open
source does not explain 5.1: in PowerShell v6.0.0 and master, `CommandLineParameterParser.cs`
makes every argument after the script that begins with a dash a parameter (master: one
longer than the dash alone, so pwsh 7 keeps a lone `-` as a plain argument), the name of
`-` and of `-:foo` comes out empty, and `MergedCommandParameterMetadata.GetMatchingParameter`
throws on an empty name; `ParameterBinderController` calls it for a parameter with a value
(`BindParameter`) and for one without, whether or not another argument follows
(`ReparseUnboundArguments`). That predicts the pwsh 7 results and the 5.1 rejection of
a lone `-`; read as 5.1, the v6.0.0 code would also fail on `-:foo`, which the 5.1 run
contradicts. Windows PowerShell 5.1's own source is not published, so why it passes
`-:foo`: not checked; the rule above avoids both shapes. (Source-checked:
PowerShell v6.0.0 and master, `CommandLineParameterParser.cs`, `Parameter.cs`,
`MergedCommandParameterMetadata.cs`, master `ParameterBinderController.cs`; the comment
above `Get-Arguments` in `getty-bun.ps1`.)

**Limit: no console of its own.** Bun starts with `CreateNoWindow`, so no console
window opens for a hook. The trade-off: Ctrl+C in the host's console does not reach
Bun; to be measured on a real host before phase 3a. (Not checked.)

**Bun ends with the starter (k13).** A host that ends `powershell.exe` by its PID alone
(`TerminateProcess`, a hook timeout that does not end the tree) used to leave `bun.exe`
running. `getty-bun.ps1` now puts `bun.exe` into a job object right after starting it:
`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, and the only handle to the job is PowerShell's own,
never closed, so when PowerShell ends, however it ends, Windows ends `bun.exe`.
`JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK` keeps the processes Bun starts out of that job, so
this job never ends them (documented, `JOBOBJECT_BASIC_LIMIT_INFORMATION`; not executed apart); whether
such a child outlives the hook depends on what else holds it, below. The kernel32 calls
need C#, which `Add-Type` compiles on every call, so the class is compiled once per
profile and CLR into `<GETTY_HOME>\cache\getty-bun\job1-clr<N>.dll` (`N` is the CLR's
major version: 4 for Windows PowerShell 5.1; pwsh 7.6 builds `job1-clr10.dll`, which 5.1
cannot load). The `1` in the name changes with the class's source.

- **When it is built.** `run` and `run-ready` only load an existing DLL and never compile:
  without one, Bun runs exactly as before, at no extra cost. The build runs in `ensure`,
  also on a ready slot (so a slot an older starter installed gets it at the next
  `ensure`), and at the end of every install, by `ensure` or by a `run` that installs,
  after the slot is published, the lock released and the published `bun.exe` probed. A
  consumer that wires `ensure` into `SessionStart` (the canonical wiring) has the job from
  that session on; one that wires no `ensure` gets it only through a `run` that installs,
  and a slot installed by an older starter then never gets it. Each of these then loads
  the DLL once, built now or earlier (next point).
- **What it costs, once.** Measured on the Windows test machine (Windows 11 build 26300, Windows PowerShell
  5.1.26100 and pwsh 7.6.11, Defender real-time protection on, 2026-12-09): the first load
  of a freshly built DLL took 0.65 to 6.3 s under pwsh 7 (the Windows reviewer's runs: 1.3
  to 12.3 s) and 79 to 95 ms under 5.1, later loads, in any process, 3 to 26 ms;
  Defender scanning the new file is suspected (derived, not checked). So `ensure` and the
  install load the DLL once right after the build (4 to 6 ms when it was already there):
  the first `run` after them loaded it in 5 to 26 ms (pwsh 7) and 5 to 9 ms (5.1), against
  0.5 to 5.0 s and 72 to 96 ms without that load (6 rounds each, a fresh DLL per round).
  `ensure` on a ready slot with the build and that load took 2.5 to 3.1 s under 5.1
  (`csc.exe`) against 1.8 s without the build, 2.7 to 8.4 s under pwsh 7 against 0.8 to
  0.9 s (the build alone 0.4 to 1.1 s); the Windows reviewer's first three rounds with
  a fresh build under pwsh 7 took about 17 to 18 s, 11 s and 11 s, so expect up to about
  18 s there. Earlier runs on the same machine took 2 to 9 s
  under 5.1 and up to 11 to 14 s under pwsh 7; in the 0.3.3 integration test (k89, same
  machine and versions, 2026-12-09) an `ensure` that built the DLL for a slot an older
  starter had installed took 1.4 s (5.1) and 2.8 s (pwsh 7). On the install path that
  time comes on top of the install. After a Defender signature update a rescan on the
  first load may come back, in whichever call loads the DLL first, a `run` unless an
  `ensure` comes first (not checked).
- **Temporary file, then rename.** The build writes `job1-clr<N>.dll.<pid>.tmp` and
  renames it, so a partly written DLL never carries the name; of two concurrent builds one
  rename wins and the other drops its file. A build that is killed (a host timeout) leaves
  its `.tmp` and no marker, and the next `ensure` builds again; a build that got its name
  removes every `job1-clr<N>.dll.*.tmp` in that directory (that name only, that directory
  only, errors ignored), which can take a concurrent build's file: harmless, that build's
  rename fails and the DLL is there.
- **A failed compile is final.** It leaves `job1-clr<N>.dll.failed`, and no later call
  compiles again until that file is deleted by hand; `status` does not show it. Every
  call then runs without the job.
- **Best effort.** When the build, the load or a job call fails, Bun runs as before, with
  no output and the entry's exit code. A cache directory where nothing can be written (a
  file named `cache` in `GETTY_HOME`, an ACL) leaves no DLL and no marker: every call runs
  without the job, and every `ensure` tries the compile again.
- **Trust.** The DLL is loaded into PowerShell (`UnsafeLoadFrom`) without a check. Whoever
  can write `<GETTY_HOME>\cache\getty-bun\` can already replace `bun.exe` in a slot of the
  same `GETTY_HOME` (both belong to the same user), so the DLL adds no new party to trust.
- Language mode: unchanged, the starter fails earlier under Constrained Language (Windows
  starter, language mode).

Evidence. Executed on the Windows test machine (Windows 11 build 26300, Windows PowerShell 5.1.26100 and
pwsh 7.6.11, 2026-12-09, through ssh): `bootstrap/test/job-object.test.ts` on both, green,
and red with the build turned off in a copy of the starter (`bun.exe` still ran 10 s after
its PowerShell was ended); its `install()` is an `ensure`, which builds the DLL. The same
entry sleeping, PowerShell ended by its PID: `bun.exe` gone at once, where before the
change it still ran after 10 s. A file named `cache` in `GETTY_HOME`, a garbage
`job1-clr<N>.dll` and a `.failed` marker each gave exit 42, the entry's stdout and an
empty stderr (earlier round, when `run` still built). A `run` on a ready slot without
the DLL creates no `cache` directory. Cost per `run`, a trivial entry on a ready slot,
the starter at `651ce5c` and this one alternating, 40 rounds, medians: without the DLL
5.1 1900 and 1908 ms (median of the per-round differences +2), pwsh 7 960 and 965 ms
(+3); with the DLL 5.1 1932 and 1913 ms (-15 per round; a second 30-round run -16),
pwsh 7 966 and 981 ms (+23); an earlier round measured +19 (5.1) and +17 ms (pwsh 7).
Scenario 8b under pwsh 7 with the job failed 2 of 44 runs (the starter had not ended 10 s
after the entry's input), 0 of 12 with the build turned off; in the Windows reviewer's
later run 4 of 41, each with the first `run` after the build spending 1.3 to 12.3 s in
`UnsafeLoadFrom` (the first load, above). With that load moved into `ensure`: 42 of 42
under pwsh 7 (one `bun test -t "scenario 8b"` per run). In CI: not yet.

Detached children. In one run on the Windows test machine (2026-12-09, `bun test` started through ssh
spawning the starter) an entry that started a child with `node:child_process` `spawn`,
`detached: true`, and exited left the child running 2 s after the starter, before and
after the change, and with PowerShell ended by its PID the child kept running while
`bun.exe` went. In the Windows reviewer's run on the same machine (2026-12-09, through
ssh) a `spawn(..., {detached: true, stdio: "ignore"})` child, Bun or `PING.EXE`, was gone
after a normal end of the starter, at `651ce5c` too, likely ended with the ssh session's
own job; with `bun.exe` run directly, without the starter, it survived. Under real
Claude Code 2.1.340 in `claude -p` (the 0.3.3 integration test, k89, 2026-12-09, the
Windows test machine) a child started with `node:child_process` (`detached`, `unref()`)
or with `Bun.spawn` (`detached`) ran to its own end after the normal end of the hook,
through the polyglot under Git Bash (Windows PowerShell 5.1.26100) and through the exec
form of `powershell.exe` (5.1.26100) and of `pwsh.exe` (7.6.11), with the 0.3.3 candidate
as with v0.3.2. An interactive Claude Code session: not checked. Codex on Windows clears
its own job's `KILL_ON_JOB_CLOSE` after a normal end of the hook, so detached children
may outlive it (source-checked, openai/codex `3f65e9f`,
`codex-rs/hooks/src/engine/command_runner.rs:343-348`,
`codex-rs/utils/pty/src/win/job.rs:246-258`; not executed).

Limits: `bun.exe` joins the job a few milliseconds after it started
(`System.Diagnostics.Process` cannot start it suspended), so a kill inside that window
leaves it running. The job binds Bun to the starter's own PowerShell process, nothing
above it: its only handle lives in that PowerShell (`getty-bun.ps1:816-828`, `:877`).
Through the polyglot's batch side (`cmd /c getty-bun.cmd`) or through Git Bash, both of
which start Windows PowerShell 5.1 (`getty-bun.cmd:16`; `getty-bun.sh`
`forward_to_powershell`), PowerShell is a child of the outer shell. Windows ends no
children with their parent, so a kill of the outer shell's PID leaves PowerShell running,
and with it the job's handle and `bun.exe`; the job ends Bun only when a kill reaches the
starter's PowerShell, as when the host started `powershell.exe -File` itself (an exec
form) and ends it by its PID. Executed on the Windows test machine under Windows
PowerShell 5.1.26100: in the 0.3.3 integration test (k89, 2026-12-09) a kill of the
outer shell's PID through `cmd /c` and through Git Bash left `bun.exe` running, with the
0.3.3 candidate as with v0.3.2; after a kill of PowerShell's own PID `bun.exe` was gone
when checked with the 0.3.3 candidate and still ran with v0.3.2. Repeated with the 0.3.3
starters and a sleeping entry (k89, 2026-12-10): `cmd /d /c getty-bun.cmd run entry.js`
ran as `cmd`, `powershell`, `bun`; `Stop-Process -Force` (`TerminateProcess`) of `cmd`'s
PID left `powershell` and `bun.exe` running, `powershell`'s parent still the dead `cmd`'s
PID. `C:\Program Files\Git\bin\bash.exe -c '. "<root>/bootstrap/getty-bun.cmd" run entry.js'` with
stdin a pipe (the forwarding's `exec` path) ran as `bash.exe` (Git's `bin` wrapper),
`bash.exe`, `sh.exe` (left by the `exec` in `getty-bun.sh`), `powershell`, `bun`; a kill
of the wrapper's PID left `powershell` and `bun.exe` running. In both, a kill of
PowerShell's PID then ended `bun.exe` within 0.1 s (72 and 67 ms).

In both documented consumer wirings a shell the host started sits above the starter's
PowerShell (Claude Code: the polyglot in shell form; Codex: `commandWindows`), and both
hosts end the whole tree themselves on a hook timeout. Claude Code 2.1.340 in `claude -p`
did, `bun.exe` included, with either starter, through the polyglot under Git Bash and
through both exec forms (executed, the 0.3.3 integration test, k89, 2026-12-09; an
interactive session: not checked). Codex runs `commandWindows` through its session shell
(`-NoProfile -Command`, or `cmd /C`), never in an exec form (skill
`getty-bun-integration`, `references/codex.md`), starts that shell suspended in a job of
its own with `KILL_ON_JOB_CLOSE | BREAKAWAY_OK` (`command_runner.rs:287-291`,
`job.rs:72-81` and `:201-230`) and on a timeout terminates that whole job (`job.rs:261-277`,
else `taskkill /T /F`, `command_runner.rs:394-418`; added by "Terminate timed-out hook
process trees (#37527)", 2026-08-08) (source-checked, openai/codex `3f65e9f`; not
executed). So the job matters for an exec form or for a direct kill of the starter's
PowerShell. The Git Bash forwarding's empty-pipe path: see the NUL-stdin limit below.

**Git Bash, MSYS2 and Cygwin.** Under a `uname -s` of `MINGW*`, `MSYS*`, `CYGWIN*` or
`*_NT-*`, `getty-bun.sh` forwards every call to the `getty-bun.ps1` next to it
(`${0%.sh}.ps1`), so both starters share slot and lock. It runs Windows PowerShell
5.1 from `$SYSTEMROOT\System32\WindowsPowerShell\v1.0\powershell.exe` (else
`powershell.exe` or `pwsh.exe` on `PATH`) with the flags above, by `exec` (with a stdin
that is a character device but no terminal, such as `/dev/null`, through an empty pipe,
see the NUL-stdin limit below), arguments unchanged; streams are PowerShell's; exit
code: see the limit below. It needs `cygpath`. A `GETTY_HOME` starting with `/` is
converted with `cygpath -w`; an empty or relative one passes unchanged and is rejected
by `getty-bun.ps1`. A missing `getty-bun.ps1`, `cygpath` or PowerShell fails with one
`getty-bun: ` line. (Shared slot and lock under Git Bash: executed, CI 45572032454. The
converted `GETTY_HOME` and the unchanged arguments under Git Bash: executed, CI
45589361806, `[GETTY_HOME in POSIX form]` and `[arguments]` on both legs, jobs
139119150551 and 139119150607. The failure lines and the empty or relative `GETTY_HOME`
passed unchanged: executed in the suite, `bootstrap/test/forwarding.test.ts`, with a fake
`uname`, `cygpath` and PowerShell under dash 0.5.12 and bash 5.2.37 on Linux, and under
BusyBox 1.37.0 when `GETTY_BUN_TEST_BUSYBOX` names one (else those rows skip themselves);
on Git Bash: not checked. The stdin rule of the NUL-stdin limit: the same test file
(a terminal on stdin, which needs a pty, not checked), and on Git Bash CI 45597390051,
see that limit.)

**Limit: `usr\bin\bash.exe` without a login shell (the message is from 0.3.4, k98).**
Git for Windows' `usr\bin\bash.exe` started directly (not through the `bin\bash.exe`
wrapper, and without `-l`) has no `/usr/bin` on `PATH`, so `getty-bun.sh` finds no
`uname` and exits 1 before it can
forward, with `getty-bun: uname not found on PATH; under Git Bash start bin\bash.exe or
bash -l (usr\bin\bash.exe without a login shell has no /usr/bin on PATH)` (k98). This
holds only when the Windows `PATH` does not already name Git's `usr\bin` (the Git for
Windows installer's "optional Unix tools" choice adds it, and apparently GitHub's runners
have it: CI 45589361806 forwarded and exited 0 from a direct `usr\bin\bash.exe`). A
`uname` that is found but fails still gives `getty-bun: uname failed`. In `run-mcp` that
line is normally followed by the stub server; with no `awk` either (the same missing
`/usr/bin`), `run-mcp` ends after the line with exit 1 and no stub (k102; it was 127,
`exec: awk: not found`). Whether a real
host starts `usr\bin\bash.exe` that way: not checked (Claude Code 2.1.341's binary names
the `bin` wrapper; `CLAUDE_CODE_GIT_BASH_PATH` could point elsewhere). (The exit 1 on
the Windows test machine: executed, k86 review, 2026-12-10, with the old line; the new
line: executed on Linux, `bootstrap/test/uname-path.test.ts`, under dash 0.5.12 with
`PATH` naming an empty directory; its BusyBox rows run only with
`GETTY_BUN_TEST_BUSYBOX`, and by hand BusyBox 1.37.0 gave the same line.)

**Limit: PowerShell blocked by policy.** Where AppLocker or App Control (WDAC) blocks
`powershell.exe`, the forwarding's executable check still passes and starting it fails:
the caller sees exit 126 and the shell's own error line, not a `getty-bun: ` line. (Not
checked.)

**Limit: exit codes through Git Bash.** The caller gets PowerShell's exit code as the
MSYS runtime passes it on. Exit codes 0, 1, 2, 7 and 42 come back unchanged by `exec`,
with stdin on a pipe (executed, CI run 45579886904, commit `78a5d2e`, both legs, same
image and versions as above, MSYS runtime 3.6.10-5a1665c8). On the empty-pipe path of
the NUL-stdin limit exit 0 comes back (executed, CI 45597390051, commit `f12fa1d`), and
so does 42: `exec sh getty-bun.sh run entries/echo.ts 42 < /dev/null` inside
`bin\bash.exe`, with `x` on bash's own stdin, returned 42 with empty stdout and no
timeout (executed, CI 45601335472, commit `31a10b0`, jobs 139160728685, 139160728299
and 139160727955; that this `/dev/null` takes the empty pipe: source, with the `chr` it
shows in the NUL-stdin limit). The suite reads these codes
through `Bun.spawn`, whose exit code on Windows is only the low byte of the real one
(source-checked, Bun 1.4.5 `src/spawn/process.rs`). The full code, read as
`$LASTEXITCODE` by an outer Windows PowerShell 5.1 `powershell.exe` with `x` on stdin:
an entry's `process.exit(256)` gives 0 and `process.exit(3221225477)` gives 5, alike
through bare `bun.exe`, through the starter called directly (5.1 and 7 legs) and through
the `bin\bash.exe` forwarding (executed, CI 45589361806, commit `3f6487a`, jobs
139119150551, 139119150607 and 139119150205, and again in CI 45597390051, commit
`f12fa1d`). So Bun 1.4.5 on Windows itself exits with the low byte of the entry's code,
and the starters and the forwarding pass on what Bun exits with, unchanged, for these
values: an entry's exit code on Windows is 0 to 255. The forwarding runs Windows
PowerShell 5.1 when `$SYSTEMROOT` has it (source-checked, `getty-bun.sh`
`forward_to_powershell`; executed but indirect: in the pwsh scenario job 139086960775
of CI 45579886904 the orphaned process left by the forwarded call is named
`powershell`, not `pwsh`). A PowerShell exit code from `0xC0000000` up (an NTSTATUS)
maps differently on the forwarding's two paths. A caller outside MSYS, such as a host,
sees by `exec` 2816 for an access violation, 1024 for an illegal instruction, 2560 for
no memory, 512 for a Ctrl+C exit and 127 for any other, and through the empty pipe of
the NUL-stdin limit 139, 132, 138 and 130, with 127 staying 127. A caller inside MSYS,
such as a Git Bash shell, gets `$?` 139, 132, 138, 130 and 127 on both paths.
(Source-checked, first by the Windows reviewer, `git-for-windows/msys2-runtime` at
`5a1665c8a0fb`, `winsup/cygwin`: `pinfo.cc` 122-184 maps the NTSTATUS to SIGSEGV,
SIGILL, SIGBUS or SIGINT, which are 11, 4, 10 and 2 (`include/cygwin/signal.h` 351-361),
or to exit 127; `pinfo.cc` 205-240 swaps the bytes of the wait status only for a caller
outside MSYS (232); `spawn.cc` 929 takes that path after `exec`; `sigproc.cc` 1341
hands the wait status to a waiting MSYS parent; `dcrt0.cc` 1261 makes the shell's
`exit $?` pass on the low byte. That the shell's `$?` for a child ended by signal N is
128 plus N: the bash manual, EXIT STATUS, checked in the bash 5.2.37 manual page, not in
Git Bash's 5.3.15. On the empty-pipe path bash may also print its own line for the
signal, such as `Segmentation fault`, on stderr: not checked.) What the NTSTATUS of a
native crash becomes through Git Bash, on either path: not measured.

**Limit: Git Bash with a NUL stdin.** Git Bash started with a NUL handle as stdin (what
Bun's stdin `"ignore"` or an empty buffer gives) shows fd 0 as `/dev/null`, `[ -t 0 ]`
false. An MSYS program reading it gets end of input at once (`cat | wc -c` prints 0),
but a native program started with that fd 0 blocks: `powershell.exe` prints
`[Console]::IsInputRedirected` as True and then blocks in `Read`, and the forwarded call
blocks too, also with `MSYS=disable_pcon`. Git for Windows' `bin\bash.exe` wrapper is
not the cause: `usr\bin\bash.exe` started directly blocks the same way. A pipe closed at
once is not affected: MSYS shows `pipe:[0]`, `powershell.exe` reads 0 bytes and the
forwarded call exits 0. (Executed, CI 45589361806, commit `3f6487a`, rows a to d of the
stdin diagnostics and the asserted `usr\bin\bash.exe` case, in each of the three Windows
test jobs 139119150551, 139119150607 and 139119150205; the cause inside MSYS: not
checked.) The forwarding therefore gives PowerShell an empty pipe (`: | powershell.exe
...`, then `exit $?`) when stdin is a character device but no terminal, and keeps `exec`
for a terminal, pipe, file or closed stdin. On Git Bash this ends the hang:
`[ -c /dev/stdin ]` holds for an inherited NUL handle (row a prints `notty`, `chr`,
`/dev/null`; for a pipe closed at once `notty`, `notchr`, `pipe:[0]`), the asserted
`usr\bin\bash.exe` case and a `</dev/null` redirected inside Git Bash exit 0, the
forwarding with `MSYS=disable_pcon` and the `bin\bash.exe` variants (shared console,
`windowsHide`, detached) exit 0 with no output, and the runner's orphan cleanup
terminated no process. A raw `powershell.exe` under MSYS with that stdin still blocks:
the MSYS behavior itself is unchanged. (Executed, CI 45597390051, commit `f12fa1d`, in
each of the three Windows test jobs 139146959172, 139146959347 and 139146959363. The
rule itself: source, `getty-bun.sh` `forward_to_powershell`, and
`bootstrap/test/forwarding.test.ts`, above.) A `/dev/null` that bash opens itself (`exec </dev/null` inside `bin\bash.exe`,
with `x` on bash's own stdin) is a character device as well (`chr`), so the forwarding
gives it the empty pipe too; yet a raw `powershell.exe` reading it prints True and reads
0 bytes without blocking. In these rows only the inherited NUL handle blocks (row c timed
out again). So far as this row shows, such a `/dev/null` needs no empty pipe; through
the pipe the entry's code still comes back (42, see the exit-code limit). (Executed, CI
45601335472, commit `31a10b0`, jobs 139160728685, 139160728299 and 139160727955; that it
takes the empty pipe: source; the cause inside MSYS: not checked.) On the empty-pipe
path the shell waits for PowerShell, with its own traps removed: a signal sent to the
shell's PID ends only the shell, and PowerShell and Bun keep running (local
check on Linux with a fake PowerShell, which shows it for PowerShell only; on Git Bash:
not checked; k13). This remains a limit: the job object of "Bun ends with the starter"
binds Bun to PowerShell, which the shell's end does not reach, and `getty-bun.sh` does not
change it. On the `exec` path a kill of the outer `bin\bash.exe`'s PID
(`TerminateProcess`) left PowerShell and `bun.exe` running too (executed, k89,
2026-12-10, Windows PowerShell 5.1.26100; "Bun ends with the starter", limits); the
same kill in the 0.3.3 integration test (k89, 2026-12-09) did not record which path it
took. A kill of the `sh.exe` that the `exec` leaves, through MSYS `kill`: not checked.
Before the rule, such a hang could leave `bun.exe` behind (executed:
the runner terminated an orphaned bash, powershell and bun at the end of each of the
three Windows test jobs of CI 45579886904; k13). A pipe with data through
`bin\bash.exe` passes (executed, CI 45579886904). For Claude Code the windows-developer
repository measured that the hook JSON arrives on stdin and then end of input
(`docs/hook-start-windows.md` there, Claude Code 2.1.287), so that stdin is no NUL
handle; that it is a pipe, which the forwarding hands on by `exec`: inferred, the note
does not record the handle type. For Codex: not measured.

**Limit: MSYS path conversion.** The forwarding sets `MSYS_NO_PATHCONV=1` and
`MSYS2_ARG_CONV_EXCL='*'` so that the MSYS runtime does not rewrite arguments that look
like POSIX paths. Both stay in the environment of PowerShell, Bun and the entry: an MSYS
program the entry starts (`bash`, Git's tools) then passes POSIX paths to native
programs unconverted. The starters leave them in place, since they cannot tell them from
values the user set.

## Polyglot: `getty-bun.cmd`

`getty-bun.cmd` ([ADR 0010](../docs/adr/0010-claude-code-on-windows-cmd-polyglot.md))
serves Claude Code hooks in shell form, whose one line has to start under `sh -c` on Linux
and macOS, under Git Bash on Windows and under PowerShell on Windows without Git Bash.
(Claude Code 2.1.340 in `claude -p` ran shell-form hooks through Git Bash on the Windows
test machine: executed, the 0.3.3 integration test, k89, 2026-12-09; an interactive
session: not checked. Its record lists the process tree bash, sh, powershell, bun, with
one bash; whether that was Git's `bin\bash.exe` wrapper is not recorded. The line run by
hand under the wrapper showed two `bash.exe` above `sh.exe` ("Bun ends with the
starter", limits). The Claude Code 2.1.341 binary carries `C:\Program Files\Git\bin\bash.exe`
and its `Program Files (x86)` counterpart as built-in Git Bash candidates, Git's
`bin\bash.exe` wrapper rather than `usr\bin\bash.exe`: source-checked by a string search
of the binary, not executed.) It holds no pin and selects no version, so the template
copies it unchanged; it must sit next to `getty-bun.sh` and `getty-bun.ps1`. Pure ASCII,
LF line endings.

The hook line, shell form (no `args`):

```
. "${CLAUDE_PLUGIN_ROOT}/bootstrap/getty-bun.cmd" run dist/hook.js; exit $LASTEXITCODE
```

in `hooks.json`:

```json
"command": ". \"${CLAUDE_PLUGIN_ROOT}/bootstrap/getty-bun.cmd\" run dist/hook.js; exit $LASTEXITCODE"
```

- `.` is the one call both families read alike: a POSIX shell sources the file with the
  arguments, PowerShell's dot-source operator runs a `.cmd` through `cmd.exe` with them.
- The double quotes keep a root with spaces in one word, in both.
- `; exit $LASTEXITCODE` is for PowerShell, whose `-Command` turns any non-zero exit code
  of a native last command into 1 (documented for 5.1 and 7; executed with pwsh 7.7.0 on
  Linux: `sh -c 'exit 2'` as the last command gave 1, with the tail 2; on Windows the line
  with the tail gave the entry's 7 and 3 back from Windows PowerShell 5.1 and pwsh 7,
  executed, CI 46035250753, `bootstrap/test/polyglot.test.ts`; exit 2 through the tail on
  Windows: not checked). Claude Code's exit 2 needs it. A POSIX shell never reaches it, since the polyglot replaces the shell by
  `exec` or exits. Its limit: when PowerShell cannot find the polyglot, `$LASTEXITCODE` is
  unset and the line exits 0 after PowerShell's error on stderr. How Claude Code hands the
  line to PowerShell, and whether it substitutes `${CLAUDE_PLUGIN_ROOT}` into it before
  (PowerShell would read `${CLAUDE_PLUGIN_ROOT}` as its own, empty variable): not checked
  here; windows-developer measured a dot-sourced polyglot starting (probe q6).
- The polyglot call comes first in the line, nothing before it (the dash fallback below
  needs that and fails otherwise). A command substitution inside the line (`$(...)`,
  backticks) runs twice under dash, once in dash and once in the bash that re-runs the
  line: keep them out of it.
- Entry arguments: words that mean the same to `sh` and PowerShell; quote anything else in
  single quotes. On Windows, `cmd.exe` reads the arguments as PowerShell writes them onto
  its command line, so `&`, `|`, `<`, `>`, `^` and `%` there are `cmd.exe`'s: keep them
  out of polyglot lines (not checked). From a PowerShell hook shell (Windows PowerShell
  5.1 and pwsh 7) `'--%'` does not reach the entry and `'-Command x'` arrives as two
  (`-Command`, `x`); with Git Bash as the hook shell the same list arrived unchanged
  (executed, CI 46031834399 and 46035250753, `bootstrap/test/polyglot.test.ts`;
  `cmd.exe /d /c` running the `.cmd` itself: checked there for stdin, stdout and exit
  code only, with no dash arguments; where PowerShell loses them: not checked). That any
  argument beginning with `-` and containing a blank splits so: derived from `-Command x`,
  the one such argument run. So a polyglot line passes neither `--%` nor such an
  argument; plus the Windows limits of `-File` above (no lone `-`, nothing beginning with
  `-:`; `- x` failed through the polyglot from every Windows hook shell, the lone last
  `-` and `-:foo` there: not checked).

**POSIX side.** The batch part is a here-document to `:` for the shell. The shell part
then hands the call to `sh <dir>/getty-bun.sh "$@"` by `exec`, so Bun runs under the hook
shell's PID and the exit code is the starter's. A sourced file has no reliable `$0`:

| Shell | `. file args` sets `$@` | names the sourced file | `<dir>` from |
|---|---|---|---|
| bash 5.2.37, also as `sh` and `--posix` (macOS `/bin/sh`, Git Bash's `sh`) | yes | `BASH_SOURCE` | `BASH_SOURCE` |
| BusyBox sh 1.37.0 | yes | no | `$CLAUDE_PLUGIN_ROOT/bootstrap` |
| dash 0.5.12 (Debian and Ubuntu `/bin/sh`) | no: it ignores them, `$@` stays the shell's own | no | bash, below |
| zsh 5.9 | yes | `$0` (`FUNCTION_ARGZERO`, its default) | `$0` |

A shell that runs the file as a script (`sh getty-bun.cmd run ...`) has it in `$0`. In
dash, which drops the arguments, the polyglot reads its own shell's command line from
`/proc/$$/cmdline` (with `xargs -0`) and, when it is `<sh> -c '<line>'`, `<line>`
starts with `. ` and the word after the dot names `getty-bun.cmd` (`getty-bun.cmd` or a
path ending in `/` or `\` and `getty-bun.cmd`; the word is a double- or single-quoted
string, optionally followed by unquoted text, or an unquoted word, then a blank or the end
of the line), runs that same line again under `bash` by `exec`: the dot then passes the
arguments and `BASH_SOURCE` names the file. Never from bash or zsh, and only once: it
exports `GETTY_BUN_POLYGLOT_REEXEC=1` before the `exec`, and when that is already set
where it would re-run the line (a `bash` on `PATH` that is dash, or anything else that
drops the arguments too), it fails with one `getty-bun: ` line and exit 1 instead of
re-running the line forever. The polyglot removes the marker before `getty-bun.sh`
starts, so neither the starter nor the entry sees it; a hook environment that already
carries it makes dash fail the same way.
Whatever ran in dash before the polyglot would run a second time under bash, so the first
word is the gate: a line such as `. ./side.sh; . "<root>/bootstrap/getty-bun.cmd" run
e.js` fails, after `side.sh` has run once. Without `/proc`, `bash` or `xargs`, or with
any other line, it fails with one `getty-bun: ` line and exit 1, as it does when no
directory is found. Extra
arguments of the `sh -c` itself (`sh -c '<line>' a b`) would reach dash as `$@`; Claude
Code passes none. (Executed with the in-progress `getty-bun.sh` of 0.2.0 against a local
mirror, on Linux: dash 0.5.12, bash 5.2.37, `bash --posix` and BusyBox 1.37.0 ran the line
above with a root containing a space, the entry got `-x`, `-x:foo`, `--`, `-`, `--%`,
`-File`, `-Command`, `a b` and `$x`, the hook input on stdin and exit 7 back; dash and
bash ran Bun under the shell's PID; without `CLAUDE_PLUGIN_ROOT` dash (through bash) and
bash ran, BusyBox failed with the one line; dash without `bash` on `PATH` failed with the
one line; `sh getty-bun.cmd` from another directory and from `bootstrap/` ran; zsh 5.9
(Debian's `zsh-static`) ran the line with exit 2 back and, without `CLAUDE_PLUGIN_ROOT`,
found the file through `$0`. `bootstrap/test/polyglot.test.ts` passed for `sh`, dash, bash,
BusyBox sh and zsh: 20 tests. macOS: executed, CI 46035250753, the macOS arm64 and x64
scenario legs, with `/bin/sh` and `/bin/bash` (bash 3.2) and zsh (a zsh row skips when no
zsh is found, which a green job does not exclude; macOS ships `/bin/zsh`): stdin and
stdout byte for byte with exit 7, the dash arguments, exit 2 and 7 unchanged, the run
without `CLAUDE_PLUGIN_ROOT` and a starter failure; dash, installed from Homebrew, failed
there with the one line and exit 1, as documented for a system without `/proc`. Git Bash:
executed, CI 46035250753, the Windows legs, the same rows, exit 2 included, plus a root
with backslashes followed by `/bootstrap/getty-bun.cmd` (bytes and exit 7); there Git Bash
dot-sources this half, which runs `getty-bun.sh` and its forwarding to `getty-bun.ps1`, and
the dash arguments with `--name`, `--name=value` and `--name=a:b` among them passed
unchanged: executed, CI 46055182446, the same legs and test. The
first-word gate, a local run outside the suite with a stub `getty-bun.sh` on Linux, not in
CI: dash re-ran `. "<root>/..."`, `. '<root>/...'`, `. "$VAR/bootstrap/getty-bun.cmd"` and
`. "$VAR"/bootstrap/getty-bun.cmd` with their arguments; `. ./side.sh; . "<root>/..." run
e.js` and `. "<root>/bootstrap/getty-bun.cmd";. ./side.sh run e.js` failed with the one
line and exit 1, `side.sh` having run once in the first; bash, zsh 5.9 and BusyBox sh with
`CLAUDE_PLUGIN_ROOT` ran unchanged. Of these, the `side.sh` line is in the suite: executed,
CI 46055182446, the linux-x64 and linux-arm64 scenario legs, `bootstrap/test/polyglot.test.ts`
(dash: `side.sh` ran once, one line, exit 1, nothing on stdout, no request to the mirror);
the other variants stay the local run. The re-run guard, the same kind of local run with dash
0.5.12 and bash 5.2.37: with a `bash` on `PATH` that is a link to dash, the line failed
with the one line and exit 1, where without the guard it never ended (exit 124 under
`timeout 3`); with the real bash, dash re-ran the line and a stub `getty-bun.sh` got the
arguments without `GETTY_BUN_POLYGLOT_REEXEC`, as it did under bash and zsh 5.9. Linux:
executed, CI 46055182446, the linux-x64 and linux-arm64 scenario legs,
`bootstrap/test/polyglot.test.ts`: stdin and stdout byte for byte, the dash arguments
(`--name`, `--name=value` and `--name=a:b` among them), exit 2 and 7 unchanged, the run
without `CLAUDE_PLUGIN_ROOT` (not under BusyBox sh, which names a sourced file nowhere)
and a starter failure under `sh` (dash), dash, bash, BusyBox sh and zsh, zsh installed
there by CI from that run on (k68), and the re-run guard row (a `bash` on `PATH` that
execs dash: one line, exit 1, within seconds).)

**Batch side.** `cmd.exe` skips the first line (a label to it), and runs

```
setlocal EnableExtensions DisableDelayedExpansion
set "ERRORLEVEL="
if not exist "%~dp0getty-bun.cmd" (>&2 echo getty-bun: getty-bun.cmd cannot tell its own directory; call it by its full path& exit /b 1)
if not defined SystemRoot (>&2 echo getty-bun: SystemRoot is not set; getty-bun.cmd runs Windows PowerShell from its System32& exit /b 1)
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0getty-bun.ps1" %*
exit /b %ERRORLEVEL%
```

with `@echo off`, so nothing but the starter writes to stdout; stdin, stdout and stderr
pass from `cmd.exe` to PowerShell unchanged, and the exit code is the starter's. These are
the Codex `commandWindows` flags; Windows PowerShell 5.1 by its absolute path, since
`cmd.exe` looks in the current directory before `PATH` and a hook's current directory is
the user's project. `%~dp0` is the polyglot's own directory, `%*` the arguments as
`cmd.exe` received them; `getty-bun.ps1` then reads them from its process command line
(above, "Entry arguments"). LF line endings (`.gitattributes` `eol=lf`): `cmd.exe` runs
an LF-only batch file line by line, but its label search for `goto` and `call :label` and
its multi-line parenthesised blocks are unreliable there, so the batch part has none of
them (each check's parentheses open and close on one line), and `cmd.exe` stops at
`exit /b` before it reaches the POSIX part. (Executed, CI 46035250753, the
Windows PowerShell 5.1 and pwsh 7 scenario legs, `bootstrap/test/polyglot.test.ts`:
the batch side dot-sourced from Windows PowerShell 5.1 and pwsh 7 passed stdin and stdout
byte for byte with exit 7, the entry's arguments (but `'--%'` and `'-Command x'`, Entry
arguments above; `--name`, `--name=value` and `--name=a:b` among them: executed, CI
46055182446, the same legs and test), exit 3 without `CLAUDE_PLUGIN_ROOT` and a starter
failure as exit 1; `cmd.exe /d /c getty-bun.cmd` passed stdin and stdout byte for byte
with exit 7, with no dash arguments (`run entries/echo.ts 7`). Not checked: dash arguments
given to `cmd.exe /d /c` directly, exit 2 through the PowerShell tail, a host that keeps stdin
open through the polyglot, and the cost of the extra PowerShell start on a desktop: a
windows-developer card. These runs had the PowerShell line and `exit /b %ERRORLEVEL%` only;
the four lines before them came with k111 and k120.)

The four lines before the PowerShell call (k111; the `SystemRoot` check k120), as in the
launcher's `getty-bun.cmd` ("Windows launcher", above). The three k111 lines passed their
rows on Windows: `cmd /e:off`, an `ERRORLEVEL` variable in the environment, and the
own-directory check (executed, CI 50979089543, the Windows PowerShell 5.1 and pwsh 7
scenario legs, `bootstrap/test/polyglot.test.ts`; no row turns delayed expansion on). The
`SystemRoot` check passed its row with `SystemRoot` unset (executed, CI 51377697055, the same
legs and test), as the launcher's did (executed, CI 48932037826,
`bootstrap/test/launcher.test.ts`):

- *`setlocal EnableExtensions DisableDelayedExpansion`.* `%~dp0`, `exit /b` and a dynamic
  `%ERRORLEVEL%` need `cmd.exe`'s command extensions, which `cmd /e:off` or the registry
  can turn off; `setlocal EnableExtensions` turns them on whatever the setting was
  (documented, Microsoft Learn, setlocal). With delayed expansion off, a `!` in the
  directory or the arguments stays a `!` under `cmd /v:on` or the `DelayedExpansion`
  registry value too.
- *`set "ERRORLEVEL="`.* A variable named `ERRORLEVEL` in the environment would shadow
  `%ERRORLEVEL%`, so every run would end with its value instead of the starter's exit code.
  It is cleared before PowerShell starts, so neither PowerShell nor the entry sees it; not
  after, where a successful `set` in a `.cmd` file resets the `ERRORLEVEL` to 0 (documented
  by SS64).
- *`if not exist "%~dp0getty-bun.cmd"`.* Called by a quoted bare name found through `PATH`
  (`"getty-bun.cmd" run x.js`), `cmd.exe` gives `%~dp0` the working directory, a known
  `cmd.exe` bug; without the check a `getty-bun.ps1` lying in the user's project would
  run with `-ExecutionPolicy Bypass`. The launcher's way round it, `call :label`,
  needs the label search that LF line endings make unreliable, so this file fails closed:
  one `getty-bun: ` line on stderr and exit 1. (Executed, CI 50979089543, the same legs:
  called as `"getty-bun"` and as `"getty-bun.cmd"` through `PATH` from a directory with a
  decoy `getty-bun.ps1`, and as a copy named `renamed.cmd` next to such a decoy, through
  `cmd /d /c` and the hook line in PowerShell 5.1 and 7: exit 1 each time, and the decoy
  did not run.) The hook line names the polyglot by its full
  path and does not meet this. What stays: a working directory that
  itself holds a `getty-bun.cmd` and a `getty-bun.ps1` passes the check, and that
  `getty-bun.ps1` runs. `cmd.exe` looks in the working directory before `PATH`, so there a
  bare name runs that directory's own `getty-bun.cmd` anyway, unless
  `NoDefaultCurrentDirectoryInExePath` is set.
- *`if not defined SystemRoot`.* In a batch file an unset `%SystemRoot%` expands to nothing
  (it stays literal only on an interactive `cmd.exe` line), so the path would become
  `\System32\WindowsPowerShell\v1.0\powershell.exe` on the current drive, the project's,
  where a standard user may be able to create that directory at the drive's root, and a
  `powershell.exe` put there would run. (Derived; not checked.) The check ends the call with
  one `getty-bun: ` line on stderr and exit 1 instead (executed, CI 51377697055, the same
  legs: `getty-bun.ps1` did not run). `set "SystemRoot="` removes the
  variable, so for `cmd.exe` empty and unset are the same. `if defined` needs the command
  extensions, so the check comes after `setlocal`.

`cmd.exe` reads a running batch file on from its old byte offset ("Windows launcher", "The
same bytes in every release"), so a polyglot overwritten in place by one with other batch lines
while a call runs can read mid-line once and end with a wrong exit code (derived; not
checked). From the polyglot of 0.2.0 to 0.3.5 (the same bytes in all of them) to this one,
`cmd.exe` would resume at byte 690, the old `exit /b` after the PowerShell line, which here
lies inside a `rem` line before the PowerShell line: the rest of that comment
would run as a command, and then the lines after it, so the entry could run a second time
(offsets computed from the files; the rest derived, not run on Windows).

**Limits of the batch side.** What the environment around `cmd.exe` can do to the line,
none of it checked on Windows but the unset `SystemRoot`:

- *AutoRun.* PowerShell starts a `.cmd` as `cmd.exe /c <file> <args>`, without `/d`, so a
  `Command Processor\AutoRun` registry value (`conda init` writes one) runs first; its
  output can land on the hook's stdout, ahead of the hook JSON, and a `cd` in it changes
  the directory the starter and the entry start in. (Derived from `cmd /?` on `/d` and
  AutoRun; how PowerShell builds the call: not checked.)
- *UNC current directory.* With the hook's current directory on a UNC path
  (`\\server\share\...`), `cmd.exe` warns that it does not support it and switches to
  the Windows directory, so the entry's `processCwd` is `C:\Windows`, not the project.
  (Derived from `cmd.exe`'s documented behavior; the stream of the warning and the rest:
  not checked.)
- *`SystemRoot` unset or wrong.* Unset: one `getty-bun: SystemRoot is not set ...` line,
  exit 1 (executed, above). A `SystemRoot` set to another directory is not detected: `cmd.exe`
  runs the `powershell.exe` under it. (Derived; not checked.)
- *`$` or a backtick in the plugin root.* PowerShell expands both inside the line's
  double quotes, looks for a polyglot that does not exist, writes its error on stderr and,
  with `$LASTEXITCODE` unset, the line exits 0: the hook fails open. (Derived from
  PowerShell's double-quoted string rules; not checked.)

**Limits of the POSIX side.** Where the line fails before the polyglot runs, the exit code
is the shell's, not the starter's, and some shells give 2, which Claude Code reads as a
blocking error (documented, hooks reference): the hook then blocks every call it serves.

- *Missing polyglot.* A `getty-bun.cmd` that is not at the line's path (a plugin root
  that does not hold it): dash 0.5.12 and BusyBox sh 1.37.0 end with 2, bash 5.2.37 (also
  `--posix`) with 1, zsh 5.9 with 127, each after its own message on stderr. Not new in
  0.2.0: `sh <missing getty-bun.sh>` gave 2 in dash for a 0.1.0 hook line as well. From
  PowerShell the same case exits 0 (above, `; exit $LASTEXITCODE`).
- *CRLF line endings.* A polyglot checked out with CRLF (Git for Windows with
  `core.autocrlf=true` and no attribute) is a syntax error for the shell: dash, bash and
  BusyBox sh end with 2, zsh with 126, before the starter runs. So the consumer's
  `.gitattributes` must give the `.cmd` `eol=lf` (`* text=auto eol=lf`, or at least
  `bootstrap/getty-bun.cmd text eol=lf`); this is mandatory, not hygiene. `cmd.exe` runs
  either form (derived: the LF batch side executed, above; a CRLF one not checked).
- *`run-mcp`.* The polyglot passes `run-mcp` through like any command; on Windows it ends
  in `getty-bun.ps1`, which does not support it (above, Windows starter, `run-mcp`; `k13`).

(Both cases executed locally outside the suite, Linux, with the shells named and the line
`. "<root>/bootstrap/getty-bun.cmd" <command>; exit $LASTEXITCODE` under `<sh> -c`; the
CRLF copy made with `sed 's/$/\r/'`. Git Bash on Windows: not checked; its bash is bash.)
