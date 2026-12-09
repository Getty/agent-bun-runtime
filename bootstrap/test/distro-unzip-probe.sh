#!/bin/sh
# Docker probe of getty-bun.sh's fallback to the distribution's unzip package (k77
# follow-up, review of 2026-12-06): runs the real starter in a fresh container without any
# extractor on PATH and compares a snapshot of / (path, type, size, mtime, ctime, mode,
# owner; everything on the container's root filesystem except GETTY_HOME) before and
# after. Not part of the suite: it pulls images and talks to the distribution's mirrors.
# Bun itself comes from the verified fixtures (GETTY_BUN_MIRROR=file:///mirror).
#
#   bootstrap/test/distro-unzip-probe.sh <image> <user|root> [ok|unsigned|term|kill|gkill]
#
#   ok        ensure, then status (default)
#   unsigned  ensure with a dnf whose downloaded rpm loses its signature (rpmsign
#             --delsign, rpm-sign installed first): the install must fail at rpmkeys
#   term|kill SIGTERM or SIGKILL to the starter PROBE_AFTER seconds (default 5) after its
#             start; then its exit, its stderr and the processes left at once and 3 s later
#   gkill     as kill, but to the starter's whole process group (the starter runs under
#             setsid, so the group is its own: it, the watchdog and every tool it started),
#             the way a host may end a hook
#
# Environment: PROBE_LISTS=keep keeps apt's package lists (default: deleted, as in a
# Dockerfile, so the starter needs private lists); PROBE_NOPASSWD=1 runs uid 1000 without
# a passwd entry; PROBE_DNF_TMP=1 creates /var/tmp/dnf-probe-before00 and dnf-1000-before00
# for uid 1000 first (dnf 4 reuses one); PROBE_STARTER=<dir> mounts another directory
# holding getty-bun.sh; PROBE_PREP='<command>' runs as root in the setup (for example
# 'yum -q -y install util-linux' on amazonlinux:2, whose image has no flock).
# Needs docker and .dev/fixtures (bootstrap/test/fetch-fixtures.ts). Run from anywhere:
#
#   bootstrap/test/distro-unzip-probe.sh almalinux:8 user
#   bootstrap/test/distro-unzip-probe.sh fedora:latest root
#   bootstrap/test/distro-unzip-probe.sh almalinux:8 user unsigned
#   bootstrap/test/distro-unzip-probe.sh debian:trixie-slim user term
#
# Exit 0 when nothing outside GETTY_HOME changed, 3 when something did (listed), 2 for a
# usage or setup error. The starter's own exit code is printed, not judged.

set -u

inside() {
  case $1 in
    setup)
      # $2: mode, $3: user|root; as root, before the first snapshot
      mkdir -p /snapx /work/home /work/gh /probe-bin
      chmod 1777 /snapx
      if [ -r /etc/os-release ] && grep -Eq '^ID(_LIKE)?=.*(debian|ubuntu)' /etc/os-release; then
        export DEBIAN_FRONTEND=noninteractive
        apt-get -qq update >/dev/null && apt-get -qq install -y --no-install-recommends curl ca-certificates >/dev/null || exit 2
        apt-get clean
        if [ "${PROBE_LISTS-}" != keep ]; then rm -rf /var/lib/apt/lists/*; fi
      fi
      if [ "$2" = unsigned ]; then
        dnf -q -y install rpm-sign >/dev/null || exit 2
      fi
      if [ -n "${PROBE_PREP-}" ]; then sh -c "$PROBE_PREP" >/dev/null || exit 2; fi
      # Copy /tmp and /var/tmp up into the container's layer now: a first entry made in them
      # during the run would otherwise also change the mtime of their parent (overlayfs).
      for d in /tmp /var/tmp; do : >"$d/.abr-probe" && rm -f "$d/.abr-probe"; done
      if [ "$3" = user ]; then
        if [ "${PROBE_NOPASSWD-}" != 1 ] && command -v useradd >/dev/null 2>&1; then
          useradd -u 1000 -M -d /work/home probe 2>/dev/null
        fi
        chown 1000:1000 /work/home /work/gh
        if [ "${PROBE_DNF_TMP-}" = 1 ]; then
          # a directory dnf 4 made for this user before: it reuses it, and it must stay
          for n in probe 1000; do mkdir -m 700 "/var/tmp/dnf-$n-before00" && chown 1000:1000 "/var/tmp/dnf-$n-before00"; done
        fi
      fi
      # PATH: one directory of links, without any extractor (and BusyBox)
      for d in /usr/local/sbin /usr/local/bin /usr/sbin /usr/bin /sbin /bin; do
        [ -d "$d" ] || continue
        for f in "$d"/*; do
          n=${f##*/}
          case $n in unzip | bsdtar | busybox | python3*) continue ;; esac
          if ! [ -f "$f" ] || ! [ -x "$f" ]; then continue; fi
          [ -e "/probe-bin/$n" ] || ln -s "$f" "/probe-bin/$n"
        done
      done
      if [ "$2" = unsigned ]; then
        real=$(readlink /probe-bin/dnf)
        rm -f /probe-bin/dnf
        cat >/probe-bin/dnf <<EOF
#!/bin/sh
# the real dnf, then the signature off the downloaded rpm
$real "\$@" || exit
for a; do case \$a in --destdir=*) d=\${a#--destdir=} ;; esac; done
for f in "\$d"/*.rpm; do rpmsign --delsign "\$f" >/dev/null || exit 1; done
EOF
        chmod 755 /probe-bin/dnf
      fi
      ;;
    snap)
      find / -xdev \( -path /proc -o -path /sys -o -path /dev -o -path /work/gh -o -path /snapx \) -prune \
        -o -printf '%p\t%y\t%s\t%T@\t%C@\t%m\t%U\n' 2>/dev/null | LC_ALL=C sort >"/snapx/$2"
      ;;
    procs)
      # every process but pid 1 (sleep) and this lister
      for p in /proc/[0-9]*; do
        n=${p#/proc/}
        [ "$n" = 1 ] || [ "$n" = "$$" ] && continue
        c=$(tr '\0' ' ' 2>/dev/null <"$p/cmdline") || continue
        case $c in "" | *"/probe.sh --inside procs"*) continue ;; esac
        echo "  $n $c"
      done
      ;;
    staging)
      # shellcheck disable=SC2012 # names for a human reader
      for s in /work/gh/runtimes/bun/.staging/*/*/*; do
        [ -e "$s" ] || continue
        echo "  $(du -sk "$s" | cut -f1) KB $s: $(ls -A "$s" | tr '\n' ' ')"
        [ -d "$s/unzip" ] && echo "    unzip/: $(ls -A "$s/unzip" | tr '\n' ' ')"
      done
      ;;
  esac
}

if [ "${1-}" = --inside ]; then
  shift
  inside "$@"
  exit $?
fi

usage() {
  echo "usage: $0 <image> <user|root> [ok|unsigned|term|kill|gkill]" >&2
  exit 2
}
[ "$#" -ge 2 ] || usage
image=$1 who=$2 mode=${3:-ok}
case $who in user | root) ;; *) usage ;; esac
case $mode in ok | unsigned | term | kill | gkill) ;; *) usage ;; esac

here=$(cd -- "$(dirname -- "$0")" && pwd) || exit 2
repo=$(cd -- "$here/../.." && pwd) || exit 2
starter_dir=${PROBE_STARTER:-$repo/bootstrap}
[ -f "$starter_dir/getty-bun.sh" ] || { echo "no getty-bun.sh in $starter_dir" >&2; exit 2; }
[ -d "$repo/.dev/fixtures" ] || { echo "no $repo/.dev/fixtures: run bootstrap/test/fetch-fixtures.ts" >&2; exit 2; }
work=$(mktemp -d "${TMPDIR:-/tmp}/abr-distro-probe-XXXXXX") || exit 2
c=abr-distro-probe-$$
# shellcheck disable=SC2317 # called by the trap
cleanup() {
  # twice: with two probes ending at once, one removal was seen to leave the container
  # behind (stopped, exit -1)
  docker rm -f "$c" >/dev/null 2>&1
  if docker container inspect "$c" >/dev/null 2>&1; then
    sleep 2
    docker rm -f "$c" >/dev/null 2>&1 || echo "container $c left behind: docker rm -f $c" >&2
  fi
  rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 2' HUP INT TERM

docker run -d --name "$c" -v "$starter_dir:/starter:ro" -v "$here/distro-unzip-probe.sh:/probe.sh:ro" \
  -v "$repo/.dev/fixtures:/mirror:ro" "$image" sleep infinity >/dev/null || exit 2
dx() {
  docker exec -e PROBE_LISTS="${PROBE_LISTS-}" -e PROBE_NOPASSWD="${PROBE_NOPASSWD-}" \
    -e PROBE_DNF_TMP="${PROBE_DNF_TMP-}" -e PROBE_PREP="${PROBE_PREP-}" "$c" sh /probe.sh --inside "$@"
}

echo "== $image, $who, $mode"
dx setup "$mode" "$who" || { echo "setup failed" >&2; exit 2; }
set --
if [ "$who" = user ]; then set -- -u 1000:1000; fi
# The first walk over / after the setup can show older mtimes for / and /var than the
# next one (overlayfs: the setup's useradd copied /var up; seen with a starter that only
# exits 0), so the snapshot is the second walk.
dx snap before && dx snap before || exit 2
# gkill: setsid makes the starter the leader of a group of its own (a background child of
# a non-interactive sh is no group leader, so setsid execs in place and $! stays its PID)
run='sh'
if [ "$mode" = gkill ]; then run='setsid sh'; fi
t0=$(date +%s.%N)
docker exec "$@" -e HOME=/work/home -e GETTY_HOME=/work/gh -e GETTY_BUN_MIRROR=file:///mirror \
  -e PATH=/probe-bin "$c" sh -c "$run"' /starter/getty-bun.sh ensure & echo "$!" >/snapx/pid; wait "$!"; r=$?; date +%s.%N >/snapx/end; exit "$r"' \
  >"$work/out" 2>"$work/err" &
job=$!
signalled=
case $mode in term | kill | gkill) signalled=1 ;; esac
if [ -n "$signalled" ]; then
  sleep "${PROBE_AFTER:-5}"
  echo "processes before the signal:"
  dx procs
  sig=TERM to=
  if [ "$mode" != term ]; then sig=KILL; fi
  if [ "$mode" = gkill ]; then to=-; fi
  docker exec "$c" sh -c "date +%s.%N >/snapx/sig; kill -s $sig -- $to\$(cat /snapx/pid)"
fi
wait "$job"
rc=$?
t1=$(date +%s.%N)
secs() { awk -v a="$1" -v b="$2" 'BEGIN { printf "%.1f", b - a }'; }
echo "ensure: exit $rc after $(secs "$t0" "$t1") s"
if [ -n "$signalled" ]; then
  echo "ended $(secs "$(docker exec "$c" cat /snapx/sig)" "$(docker exec "$c" cat /snapx/end)") s after the $sig${to:+ to the group} (clock in the container)"
  echo "processes at once:"
  dx procs
  sleep 3
  echo "processes 3 s later:"
  dx procs
  echo "staging left:"
  dx staging
fi
echo "stderr ($(wc -c <"$work/err") bytes):"
sed 's/^/  /' "$work/err"
if [ "$mode" = ok ] && [ "$rc" -eq 0 ]; then
  docker exec "$@" -e HOME=/work/home -e GETTY_HOME=/work/gh -e PATH=/probe-bin "$c" \
    sh /starter/getty-bun.sh status | tr -d '\n' | sed 's/^/status: /'
  echo
  echo "in GETTY_HOME: $(docker exec "$c" sh -c 'find /work/gh \( -name "*unzip*" -o -name "*.rpm" -o -name "*.deb" -o -name lists \) | wc -l') unzip/rpm/deb/lists entries, staging: $(docker exec "$c" sh -c 'ls -A /work/gh/runtimes/bun/.staging | wc -l') entries"
fi
dx snap after
docker cp "$c:/snapx/before" "$work/before" >/dev/null && docker cp "$c:/snapx/after" "$work/after" >/dev/null || exit 2
# path<TAB>rest: a path in one list only is new or gone, in both with other facts changed
LC_ALL=C join -t "$(printf '\t')" -a1 -a2 -e '-' -o 0,1.2,1.3,1.4,1.5,1.6,1.7,2.2,2.3,2.4,2.5,2.6,2.7 \
  "$work/before" "$work/after" | awk -F '\t' '
  $2 == "-" { print "  new:     " $1 " (" $8 ", " $9 " bytes)"; n++; next }
  $8 == "-" { print "  gone:    " $1; n++; next }
  $2 != $8 || $3 != $9 || $4 != $10 || $5 != $11 || $6 != $12 || $7 != $13 {
    w = ""
    if ($3 != $9) w = w " size " $3 "->" $9
    if ($4 != $10) w = w " mtime"
    if ($5 != $11) w = w " ctime"
    if ($6 != $12 || $7 != $13) w = w " mode/owner"
    print "  changed: " $1 " (" $2 ":" w ")"; n++
  }
  END { exit n > 0 }' >"$work/diff"
if [ -s "$work/diff" ]; then
  echo "outside GETTY_HOME:"
  cat "$work/diff"
  exit 3
fi
echo "outside GETTY_HOME: unchanged"
exit 0
