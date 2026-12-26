"""Package the verified runtime and current application files, never a user's profile."""
import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
RELEASE = ROOT / 'release'


def read(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def member(folder, relative):
    file = (folder / relative).resolve(strict=True)
    if not file.is_relative_to(folder) or not file.is_file():
        raise ValueError(f'Unexpected file outside package: {relative}')
    if file.relative_to(folder).parts[0] == 'data':
        raise ValueError('Portable profiles cannot be distributed')
    return file


def archive(folder):
    folder = folder.resolve(strict=True)
    files = [member(folder, name) for name in read(RELEASE/'runtime-files.json')]
    contents = [(ROOT/name, Path('resources/app')/name) for name in read(RELEASE/'app-files.json')]
    contents.append((ROOT/'scripts/Backup-LocalData.ps1', Path('Backup-LocalData.ps1')))
    contents.append((ROOT/'scripts/Install-Update.ps1', Path('resources/app/Install-Update.ps1')))
    for source, relative in contents:
        file = member(folder, relative)
        if digest(file) != digest(source):
            raise ValueError(f'Unpackaged change in {relative}')
        files.append(file)

    output = RELEASE/'Turkcord-Portable-Windows-x64.zip'
    stage = output.with_suffix('.tmp')
    try:
        with ZipFile(stage, 'w', compression=ZIP_DEFLATED, compresslevel=5) as bundle:
            for file in sorted(files):
                bundle.write(file, (Path('Turkcord-Portable')/file.relative_to(folder)).as_posix())
        with ZipFile(stage) as bundle:
            bad = bundle.testzip()
            if bad:
                raise ValueError(f'Archive verification failed on {bad}')
        stage.replace(output)
    finally:
        stage.unlink(missing_ok=True)

    package = read(ROOT/'package.json')
    metadata = {
        'version': package['version'], 'architecture':'win32-x64',
        'runtime':'Electron ' + package['devDependencies']['electron'],
        'portableFolder': folder.name,
        'artifacts': {p.name: {'bytes':p.stat().st_size, 'sha256':digest(p)}
                      for p in (folder/'Turkcord.exe', output)}
    }
    (RELEASE/'manifest.json').write_text(json.dumps(metadata, indent=2)+'\n', encoding='utf-8')
    print(json.dumps(metadata, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--folder', type=Path)
    options = parser.parse_args()
    default = RELEASE/'Turkcord-Portable'
    if (RELEASE/'manifest.json').is_file():
        name = read(RELEASE/'manifest.json')['portableFolder']
        if name.startswith('Turkcord-Portable') and Path(name).name == name:
            default = RELEASE/name
    archive(options.folder or default)
