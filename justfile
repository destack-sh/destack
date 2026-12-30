set shell := ["bash", "-cu"]
set windows-shell := ["C:/Program Files/Git/bin/bash.exe", "-cu"]
set dotenv-load := true
set dotenv-filename := ".env.local"

# run every database test on SQLite and the test PostgreSQL
export DESTACK_TEST_POSTGRES := env("DESTACK_TEST_POSTGRES", "postgres://postgres@127.0.0.1:55432/destack_test")

_default:
    @just --list --unsorted

# install
install:
    bun install

# update
update:
    bun update

# build the site and the distribution
build:
    bun run --cwd @platform/site build
    bun run --cwd @platform/distribution build

# generate the site's pricing and headwords
generate:
    bun run --cwd @platform/site generate

# fix every package's settings, formatting and lints
fix:
    #!/usr/bin/env bash
    set -euo pipefail
    # write the root's settings, then fix each package
    bun run destack-check configure
    cd "{{justfile_directory()}}/@destack/cli"
    for definition in "{{justfile_directory()}}"/@destack/*/destack.json "{{justfile_directory()}}"/@platform/*/destack.json; do
        bun run --silent dev fix "$(dirname "$definition")"
    done

alias fmt := fix

# check the workflows, documents, shared settings and the company site's format
check-repository:
    actionlint
    bun run destack-check check README.md AGENTS.md ARCHITECTURE.md CONTRIBUTING.md SECURITY.md @platform/site/content
    bun run destack-check format-check @platform/company/public

# check, test and bench every package
check: (postgres "up")
    #!/usr/bin/env bash
    set -euo pipefail
    just check-repository
    for directory in $(just packages); do
        echo "check $directory"
        just check-package "$directory"
        just test "$directory"
        just test "$directory" --bench
    done

# check every package with its unit tests alone, linting the modules changed since a base
check-fast base="":
    #!/usr/bin/env bash
    set -euo pipefail
    just check-repository
    base="{{base}}"
    base="${base:-$(git merge-base HEAD origin/main)}"
    workers="${DESTACK_CHECK_WORKERS:-4}"
    # check and unit-test packages across bounded parallel workers
    just packages | xargs -P "$workers" -I {} bash -ceu '
        directory="$1"
        base="$2"
        echo "check $directory"
        just check-package "$directory" --since "$base"
        just test "$directory" --fast
    ' _ {} "$base"

# list every package with sources, without test fixtures
packages:
    #!/usr/bin/env bash
    set -euo pipefail
    for directory in @destack/* @platform/*; do
        if [ -f "$directory/package.json" ] && [ -d "$directory/src" ] && [[ "$directory" != */tests/* ]]; then
            echo "$directory"
        fi
    done

# check a package's formatting, types and lints
check-package directory *arguments:
    #!/usr/bin/env bash
    set -euo pipefail
    # check the package with its pinned toolchain
    cd "{{justfile_directory()}}/@destack/cli"
    bun run --silent dev check "{{justfile_directory()}}/{{directory}}" {{arguments}}

# test a package, its unit tier with --fast, its scenario tier with --scenario, its bench tier with --bench, or given files
test directory *arguments:
    #!/usr/bin/env bash
    set -euo pipefail
    # read the tier flags and the test files
    options=()
    files=()
    for argument in {{arguments}}; do
        if [ "$argument" = --fast ]; then
            options+=(--tier unit)
        elif [ "$argument" = --scenario ]; then
            options+=(--tier scenario)
        elif [ "$argument" = --bench ]; then
            options+=(--tier bench)
        else
            files+=("$argument")
        fi
    done
    # run the package's tests through its plan
    cd "{{justfile_directory()}}/@destack/cli"
    bun run --silent dev test "{{justfile_directory()}}/{{directory}}" ${options[@]+"${options[@]}"} ${files[@]+"${files[@]}"}

# prebuild the workspace packages, layer and scenario images into the shared build store once
prebuild:
    cd "{{justfile_directory()}}/@destack/cli" && bun --conditions=development --preload @destack/package/bun/preload src/test/prebuild.ts

# bench every package's scenarios --count times in one run, then print the medians
bench *arguments:
    #!/usr/bin/env bash
    set -euo pipefail
    cd "{{justfile_directory()}}"
    # read the run count, as Go's -count, and the named packages
    count=1
    packages=""
    set -- {{arguments}}
    while [ $# -gt 0 ]; do
        if [ "$1" = --count ]; then
            count="$2"
            shift 2
        elif [ "$1" = --cpuprofile ]; then
            export DESTACK_TEST_PROFILE=1
            shift
        else
            packages="$packages $1"
            shift
        fi
    done
    # select the named packages, else every package with scenarios
    if [ -z "$packages" ]; then
        packages="$(grep -rl --include='*.scenario.ts' -e defineScenario @destack @platform | grep -v node_modules | cut -d/ -f1,2 | sort -u)"
    fi
    # name the run after the commit
    baseline="$(git rev-parse --short HEAD)"
    if [ -n "$(git status --porcelain)" ]; then
        baseline="$baseline-dirty"
    fi
    # clear and bench each package
    for directory in $packages; do
        echo "bench $directory"
        name="$(jq --raw-output .name "$directory/package.json")"
        rm -rf "target/bench/$baseline/$name"
        DESTACK_BENCH_COUNT="$count" just test "$directory" --bench
    done
    bun run @destack/test/src/bench/main.ts target/bench "$baseline"

# print the CI runners for packages, as JSON: their checks and test files not yet passed, packed by duration
schedule +directories:
    @cd "{{justfile_directory()}}/@destack/check" && bun run --silent destack-check schedule {{directories}}

# print a local universe's name, PostgreSQL server and protection, the first one's without a name
_universe name="":
    #!/usr/bin/env bun
    const universes = require("{{justfile_directory()}}/@platform/universe/local.json");
    const name = "{{name}}" || Object.keys(universes)[0];
    if (!Object.hasOwn(universes, name)) {
        console.error(`error: local universe '${name}' is unknown`);
        process.exit(1);
    }
    console.log(name, universes[name].server, universes[name].isProtected);

# start, stop or report a local PostgreSQL: a universe's, or the tests' without one
postgres action universe="":
    #!/usr/bin/env bash
    set -euo pipefail
    bin="$(brew --prefix postgresql@18)/bin"
    # read the universe's server, else the tests'
    server="$DESTACK_TEST_POSTGRES" protected=false
    if [ -n "{{universe}}" ]; then
        entry="$(just _universe "{{universe}}")"
        read -r _ server protected <<< "$entry"
    fi
    port="${server##*:}"
    port="${port%%/*}"
    # run a protected universe's in its directory, behind a password
    if [ "$protected" = true ]; then
        data="$HOME/.destack-local/{{universe}}/postgres"
        password="$HOME/.destack-local/{{universe}}/postgres.password"
        access=(--auth scram-sha-256 --pwfile "$password")
        options="-p $port -c listen_addresses=127.0.0.1 -k ''"
        # write through the drive's cache on macOS
        if [ "$(uname)" = Darwin ]; then options="$options -c wal_sync_method=fsync_writethrough"; fi
    # run the tests' beside the universes without durability, with a connection per worker
    else
        data="$HOME/.destack-postgres"
        access=(--auth trust)
        options="-p $port -k /tmp -c fsync=off -c synchronous_commit=off -c full_page_writes=off -c max_connections=300"
    fi
    # reuse a running server, else start the local one
    if [ "{{action}}" = up ]; then
        pg_isready --host 127.0.0.1 --port "$port" >/dev/null 2>&1 || "$bin/pg_ctl" --pgdata "$data" status >/dev/null 2>&1 || just postgres start "{{universe}}"
        exit 0
    fi
    # create the data at the first start, with a password readable by its owner alone
    if [ "{{action}}" = start ] && [ ! -d "$data" ]; then
        if [ "$protected" = true ]; then
            mkdir -p "$(dirname "$password")"
            (umask 077 && openssl rand -hex 32 > "$password")
        fi
        "$bin/initdb" --pgdata "$data" --username postgres "${access[@]}" --encoding UTF8 >/dev/null
    fi
    "$bin/pg_ctl" --pgdata "$data" --log "$data/server.log" --options "$options" --wait "{{action}}"

# run the local universe: universe, reset, restart, publish, desktop, cli or export; `--release` first runs it as this month's release, in scratch
[no-exit-message]
[positional-arguments]
local *arguments:
    #!/usr/bin/env bash
    set -euo pipefail
    # list the commands without one
    if [ "$#" -eq 0 ]; then
        printf '%s\n' \
            "just local universe        serve the universe until Ctrl-C" \
            "just local reset           delete its state, then serve it; main refuses" \
            "just local restart         restart it on the checkout's code" \
            "just local publish         publish the checkout's releases to it" \
            "just local desktop         serve it and run the desktop app" \
            "just local cli <command>   run the cli on its device" \
            "just local export          write each space into a file in iCloud Drive" \
            "" \
            "--universe <name>          use another universe than main, such as scratch"
        exit 0
    fi

    # read the release's version from the distribution, as a release run does, and use scratch
    arguments=("$@")
    if [ "${arguments[0]}" = "--release" ]; then
        DESTACK_VERSION="$(bun run --silent --cwd @platform/distribution src/main.ts release version)"
        export DESTACK_VERSION
        arguments=("${arguments[1]:-universe}" --universe scratch "${arguments[@]:2}")
    fi

    # run the cli on a local universe with the variables it recorded when served
    if [ "${arguments[0]}" = "cli" ]; then
        name="" index=1
        if [ "${arguments[index]:-}" = --universe ]; then
            name="${arguments[index + 1]}"
            index=3
        fi
        entry="$(just _universe "$name")"
        read -r name _ <<< "$entry"
        universe="$HOME/.destack-local/$name"
        # wait while its supervisor starts it, which stops the machine for the snapshot
        supervisor="$(jq -r .pid "$universe/supervisor.json" 2>/dev/null || true)"
        starting() { [ -n "$supervisor" ] && [ ! -f "$universe/start.json" ] && kill -0 "$supervisor" 2>/dev/null; }
        if starting; then echo "waiting for '$name' to start…" >&2; fi
        while starting; do sleep 0.1; done
        if [ ! -f "$universe/variables.env" ]; then
            echo "error: '$universe' has no variables.env: serve the universe first" >&2
            exit 1
        fi
        while IFS='=' read -r key value; do export "$key=$value"; done < "$universe/variables.env"
        # run the commands that build packages from source, as their compilers stay in node_modules
        case "${arguments[index]:-}" in
            add | remove | upgrade | dev | check | fix | test | build | publish)
                DESTACK_CLI_SOURCE=1
                ;;
        esac
        # start the machine from source too, as its bundler stays in node_modules
        if [ ! -f "$DESTACK_DIRECTORY/machine.json" ]; then
            DESTACK_CLI_SOURCE=1
        fi
        if [ "${DESTACK_CLI_SOURCE:-}" = "1" ]; then
            cd @destack/cli
            exec bun run src/main.ts "${arguments[@]:index}"
        fi
        # reuse a compiled local cli binary, rebuilding only when runtime CLI sources or version change
        cli_dir="$PWD/target/cli"
        cli_bin="$cli_dir/destack"
        cli_stamp="$cli_dir/stamp"
        cli_exclude='(^|[[:space:]])(@destack/(ui|view|theme|shader|icon|check|test)/|.*/(tests/|.*\.(test|scenario|bench)\.|.*\.md$))'
        tree="$(git ls-tree -r HEAD -- @destack @platform/distribution/src/distribution/cli.ts bun.lock | grep -Ev "$cli_exclude" | shasum -a 256 | awk '{print $1}')"
        dirty="$(git status --porcelain -- @destack @platform/distribution/src/distribution/cli.ts bun.lock | grep -Ev "$cli_exclude" || true)"
        key="${DESTACK_VERSION:-}"$'\n'"$tree"
        if [ -n "$dirty" ]; then
            paths=()
            while IFS= read -r line; do
                path="${line:3}"
                path="${path##* -> }"
                if [ -e "$path" ]; then paths+=("$path"); fi
            done <<< "$dirty"
            stats=""
            if [ "${#paths[@]}" -gt 0 ]; then
                stats="$(stat -f '%m:%z %N' "${paths[@]}" 2>/dev/null || stat -c '%Y:%s %n' "${paths[@]}" 2>/dev/null || true)"
            fi
            key="$key"$'\n'"$dirty"$'\n'"$stats"
        fi
        if [ ! -x "$cli_bin" ] || [ ! -f "$cli_stamp" ] || [ "$(cat "$cli_stamp")" != "$key" ]; then
            mkdir -p "$cli_dir"
            if [ -t 2 ]; then
                bun run --silent --cwd @platform/distribution src/main.ts distribution cli "$cli_bin" &
                build_pid=$!
                frames='⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
                frame=0
                while kill -0 "$build_pid" 2>/dev/null; do
                    printf '\r\033[2K%s compiling local cli…' "${frames:frame%10:1}" >&2
                    frame=$((frame + 1))
                    sleep 0.1
                done
                wait "$build_pid"
                printf '\r\033[2K' >&2
            else
                echo "compiling local cli…" >&2
                bun run --silent --cwd @platform/distribution src/main.ts distribution cli "$cli_bin"
            fi
            printf '%s' "$key" > "$cli_stamp"
        fi
        exec "$cli_bin" "${arguments[@]:index}"
    fi

    # write each space into a file in a new directory of iCloud Drive
    if [ "${arguments[0]}" = "export" ]; then
        options=("${arguments[@]:1}")
        directory="$HOME/Library/Mobile Documents/com~apple~CloudDocs/Destack/$(date +%Y-%m-%d-%H%M)"
        spaces="$(just local cli ${options[@]+"${options[@]}"} switch --json | jq -r '.[].space')"
        mkdir -p "$directory"
        while IFS= read -r space <&3; do
            just local cli ${options[@]+"${options[@]}"} --space "$space" export "$directory/$(tr -d @ <<< "$space" | tr / -).destack"
        done 3<<< "$spaces"
        exit 0
    fi

    # serve on the universe's PostgreSQL, and append the output to the log that a start empties
    case "${arguments[0]}" in
        universe | reset | desktop)
            name=""
            for index in "${!arguments[@]}"; do
                if [ "${arguments[index]}" = --universe ]; then name="${arguments[index + 1]}"; fi
            done
            entry="$(just _universe "$name")"
            read -r name _ <<< "$entry"
            just postgres up "$name"
            mkdir -p "$HOME/.destack-local/$name"
            bun run --cwd @platform/universe local "${arguments[@]}" 2>&1 | tee -i -a "$HOME/.destack-local/$name/universe.log"
            ;;
        *) bun run --cwd @platform/universe local "${arguments[@]}" ;;
    esac

# pack
pack target="":
    bun run --cwd @platform/distribution pack {{target}}

# serve the company site locally
company-dev:
    cd @platform/company && bunx wrangler@4.134.0 dev --port 3838

# deploy the company site
company-deploy:
    cd @platform/company && CLOUDFLARE_API_TOKEN="${CLOUDFLARE_COMPANY_API_TOKEN:?CLOUDFLARE_COMPANY_API_TOKEN is required}" bunx wrangler@4.134.0 deploy
