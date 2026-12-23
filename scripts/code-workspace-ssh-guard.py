#!/usr/bin/python3 -I
"""One-shot sshd ForceCommand. Run as a dedicated unprivileged, read-only user.
The only argument (root) is fixed by the administrator, never by the SSH client.
"""
import base64
import json
import os
import re
import stat
import subprocess
import sys
from pathlib import Path

GIT = '/usr/bin/git'
ENV = dict(PATH='/usr/bin:/bin', HOME='/var/empty', LC_ALL='C', GIT_CONFIG_NOSYSTEM='1',
           GIT_CONFIG_GLOBAL='/dev/null', GIT_TERMINAL_PROMPT='0', GIT_OPTIONAL_LOCKS='0',
           GIT_LITERAL_PATHSPECS='1', GIT_NO_LAZY_FETCH='1', GIT_ALLOW_PROTOCOL='', GIT_NO_REPLACE_OBJECTS='1')
HASH = r'[0-9a-fA-F]{4,64}'
LOG = '--format=%H%x1f%h%x1f%P%x1f%s%x1f%an%x1f%ae%x1f%aI%x1f%cI%x1e'
DETAIL = '--format=%H%x1f%h%x1f%P%x1f%s%x1f%b%x1f%an%x1f%ae%x1f%aI%x1f%cn%x1f%ce%x1f%cI'
FIXED = {
    ('rev-parse', '--show-toplevel'), ('rev-parse', '--path-format=absolute', '--git-common-dir'),
    ('rev-parse', '--verify', 'HEAD'), ('rev-parse', '--is-shallow-repository'),
    ('rev-parse', '--symbolic-full-name', '@{upstream}'),
    ('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'),
    ('symbolic-ref', '--short', '-q', 'HEAD'), ('worktree', 'list', '--porcelain', '-z'),
    ('status', '--porcelain=v2', '-z', '--branch', '--ahead-behind', '--untracked-files=all'),
    ('diff', '--numstat'), ('diff', '--cached', '--numstat'),
    ('for-each-ref', '--format=%(objectname)%00%(symref)', 'refs/remotes'),
    ('for-each-ref', '--format=%(refname)%00%(objectname)', 'refs/heads', 'refs/remotes', 'refs/tags'),
    ('for-each-ref', '--format=%(refname)%00%(objectname)%00%(*objectname)%00%(objecttype)%00%(*objecttype)',
     'refs/heads', 'refs/remotes', 'refs/tags'),
    ('for-each-ref', '--format=%(refname)%00%(refname:short)%00%(objectname)%00%(HEAD)%00%(upstream:short)%00',
     'refs/heads', 'refs/remotes'),
}


def require(condition, code=94):
    if not condition:
        raise SystemExit(code)


def safe_name(name):
    return name.lower() not in ('', '.', '..', '.ssh', '.git') and not re.search(r'[\x00-\x1f\x7f]', name)


def relative(name):
    return all(safe_name(part) for part in name.split('/'))


def hashes(values):
    return bool(values) and all(re.fullmatch(HASH, v) for v in values)


def allowed_git(a):
    # Complete argument shapes, not a list of executable subcommands. No arbitrary
    # config, output path, revision grammar, pretty format or diff driver flags.
    if tuple(a) in FIXED:
        return True
    if not a:
        return False
    if a[0] == 'merge-base':
        return len(a) == 3 and hashes(a[1:])
    if a[:2] == ['rev-parse', '--verify']:
        return len(a) == 3 and re.fullmatch(r'refs/tags/[^:~^\s]+\^\{commit\}', a[2])
    if a[0] == 'show':
        if len(a) == 4:
            return a[1:3] == ['-s', DETAIL] and hashes(a[3:])
        if len(a) == 2:
            rev, sep, name = a[1].partition(':')
            return sep and relative(name) and (rev in ('', 'HEAD') or hashes([rev]))
    if a[:3] == ['log', '--topo-order', '--date-order'] and len(a) >= 8:
        return (re.fullmatch(r'--skip=[0-9]{1,16}', a[3]) and re.fullmatch(r'--max-count=[0-9]{1,3}', a[4])
                and 1 <= int(a[4].split('=')[1]) <= 200 and a[5] == LOG and hashes(a[6:-1]) and a[-1] == '--')
    if a[0] == 'rev-list' and a[-1] == '--':
        if a[1:3] == ['--left-right', '--count'] and len(a) == 5:
            return re.fullmatch(rf'(?:{HASH}|HEAD)\.\.\.(?:{HASH}|[\w./-]+)', a[3])
        values = a[2:-1] if a[1] == '--count' else a[1:-1]
        if values[1:2] == ['--not'] and len(values) > 2:
            values = values[:1] + values[2:]
        return hashes(values)
    if a[0] == 'diff':
        if a[-1] == '--' and a[1:-3] in (['-M', '--name-status', '-z'], ['--numstat']):
            return len(a[-3:-1]) == 2 and hashes(a[-3:-1])
        if a[-2:-1] == ['--'] and relative(a[-1]):
            a = a[:-2]
        prefix = a[1:-3]
        return a[-3:] == ['--name-status', '-z', '-M'] and (prefix in ([], ['HEAD'], ['--cached']) or
                                                             (len(prefix) == 2 and hashes(prefix)))
    return False


def checked(path, metadata=False):
    p = Path(path)
    code = 93 if metadata else 91
    require(p.is_absolute() and str(p) == path and (p == ROOT or ROOT in p.parents), code)
    require(all(safe_name(x) or (metadata and x == '.git') for x in p.relative_to(ROOT).parts), code)
    require(p.resolve(strict=True) == p, code)
    return p


def git_cmd(repo):
    return [GIT, '--no-pager', '-C', str(repo), '-c', 'safe.directory=' + str(repo),
            '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'protocol.allow=never',
            '-c', 'submodule.recurse=false', '-c', 'diff.ignoreSubmodules=all', '-c', 'log.showSignature=false']


def metadata(repo):
    marker = repo / '.git'
    require(not marker.is_symlink() and (marker.is_dir() or marker.is_file()), 93)
    # Validate the worktree gitfile and commondir pointers before invoking Git.
    gitdir = marker
    if marker.is_file():
        with marker.open('rb') as f:
            pointer = f.read(4097).decode().rstrip('\n')
        require(pointer.startswith('gitdir: ') and len(pointer) <= 4096, 93)
        gitdir = checked(os.path.normpath(repo / pointer[8:]), True)
    common = gitdir
    link = gitdir / 'commondir'
    require(not link.is_symlink(), 93)
    if link.exists():
        require(not link.is_symlink() and link.is_file() and link.stat().st_size <= 4096, 93)
        common = checked(os.path.normpath(gitdir / link.read_text().rstrip('\n')), True)
    require(gitdir.is_dir() and common.is_dir(), 93)
    for item in [common / 'objects', common / 'objects/info', common / 'config', common / 'refs',
                 common / 'worktrees', gitdir / 'config.worktree', gitdir / 'index', gitdir / 'HEAD']:
        require(not item.is_symlink(), 93)
    require(not os.path.lexists(common / 'objects/info/alternates'), 93)
    # Do not execute locally configured filters or follow external config includes.
    for cfg in [common / 'config', gitdir / 'config.worktree']:
        if cfg.exists():
            require(cfg.is_file(), 93)
            result = subprocess.run([GIT, 'config', '--file', str(cfg), '--no-includes', '--name-only',
                                     '--get-regexp', r'^(filter\.|include(if)?\.|core\.(worktree|attributesfile|excludesfile|alternaterefscommand)$|diff\.(external|.*\.(command|textconv))$|gpg\.|log\.showsignature$)'],
                                    env=ENV, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            require(result.returncode == 1, 93)
    actual = subprocess.check_output(git_cmd(repo) + ['rev-parse', '--path-format=absolute', '--show-toplevel',
                                     '--git-dir', '--git-common-dir'], env=ENV, stderr=subprocess.DEVNULL)
    require(actual.decode().splitlines() == list(map(str, [repo, gitdir, common])), 93)
    return common


def emit(text):
    sys.stdout.buffer.write(text.encode() + b'\0')


def discover(start, depth, limit):
    count = 0

    def walk(p, levels):
        nonlocal count
        count += 1
        if count > limit:
            emit('limit')
            return
        if (p / '.git').exists():
            try:
                common = metadata(checked(str(p)))
                emit('repo' + ('.' if p == start else './' + str(p.relative_to(start))))
                emit('common' + str(common))
            except (OSError, SystemExit, ValueError, RuntimeError, subprocess.CalledProcessError):
                emit('skip')
        if levels:
            try:
                for child in p.iterdir():
                    if count > limit:
                        break
                    if (not child.name.startswith('.') and safe_name(child.name) and not child.is_symlink()
                            and child.is_dir() and child.name not in ('node_modules', 'vendor', 'build', 'target', 'dist')):
                        walk(child, levels - 1)
            except OSError:
                emit('skip')
    walk(start, depth)


def read_file(file, size):
    # Walk relative to open directories so a renamed parent cannot redirect the read.
    directory = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    fd = os.open(ROOT, directory)
    try:
        for part in file.relative_to(ROOT).parts[:-1]:
            child = os.open(part, directory, dir_fd=fd)
            os.close(fd)
            fd = child
        with os.fdopen(os.open(file.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd), 'rb') as stream:
            require(stat.S_ISREG(os.fstat(stream.fileno()).st_mode), 91)
            sys.stdout.buffer.write(stream.read(min(size, 2 * 1024 * 1024 + 1)))
    finally:
        os.close(fd)


def main():
    global ROOT
    require(len(sys.argv) == 2)
    ROOT = Path(sys.argv[1])
    require(ROOT.is_absolute() and ROOT != Path('/') and ROOT.resolve(strict=True) == ROOT and ROOT.is_dir(), 91)
    original = os.environ.get('SSH_ORIGINAL_COMMAND', '')
    match = re.fullmatch(r'cw-remote-v1 ([a-zA-Z0-9_-]{1,120000})', original)
    require(match)
    payload = match[1]
    try:
        request = json.loads(base64.urlsafe_b64decode(payload + '=' * (-len(payload) % 4)).decode('utf-8'))
    except (ValueError, RecursionError):
        raise SystemExit(94)
    require(isinstance(request, list) and request and all(isinstance(v, str) and
            not re.search(r'[\x00-\x1f\x7f\ud800-\udfff]', v) for v in request))
    operation, *values = request
    if operation == 'probe':
        require(not values)
        emit(os.environ.get('HOME', ''))
        sys.stdout.buffer.flush()
        try:
            subprocess.run([GIT, '--version'], env=ENV, check=True, stderr=subprocess.DEVNULL, timeout=10)
        except (OSError, subprocess.CalledProcessError):
            raise SystemExit(92)
        return

    require(len(values) >= 2 and values[0] == str(ROOT))
    if operation == 'list':
        require(len(values) == 3 and values[2] in ('dirs', 'files'))
        count = 0
        for item in checked(values[1]).iterdir():
            if item.is_symlink() or not safe_name(item.name):
                continue
            if item.is_dir():
                kind = 'g' if (item / '.git').exists() else 'd'
            elif values[2] == 'files' and item.is_file():
                kind = 'f'
            else:
                continue
            count += 1
            if count > 2000:
                emit('limit')
                break
            emit(kind + item.name)
        return

    if operation == 'read':
        require(len(values) == 3 and re.fullmatch('[0-9]{1,9}', values[2]))
        file = checked(values[1])
        require(file != ROOT and file.is_file(), 91)
        read_file(file, int(values[2]))
        return

    if operation == 'discover':
        require(len(values) == 4 and all(re.fullmatch('[0-9]{1,5}', v) for v in values[2:]))
        discover(checked(values[1]), min(int(values[2]), 6), min(max(int(values[3]), 1), 1000))
        return

    argv = values[2:]
    require(operation == 'git' and allowed_git(argv))
    repo = checked(values[1])
    metadata(repo)
    # Never return raw config (remote URLs may contain credentials). Only Git's
    # expected nonzero statuses are optional, not guard policy failures.
    result = subprocess.run(git_cmd(repo) + argv, env=ENV, stdin=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, timeout=30)
    raise SystemExit(0 if result.returncode == 0 else 1)


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
        raise SystemExit(91)
