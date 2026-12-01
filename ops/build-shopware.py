#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only

import argparse
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


repository = Path(__file__).resolve().parent.parent
plugin = repository / "shopware" / "WebwikingerPlenty"
parser = argparse.ArgumentParser(description="Build the installable Shopware plugin ZIP.")
parser.add_argument("archive", type=Path)
destination = parser.parse_args().archive.resolve()
if destination.is_relative_to(plugin):
    parser.error("Choose an archive destination outside the plugin source.")

files = [plugin / "composer.json", *sorted((plugin / "src").rglob("*"))]
with ZipFile(destination, "w") as archive:
    for path in files:
        if path.is_file():
            entry = ZipInfo(path.relative_to(plugin.parent).as_posix())
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, path.read_bytes(), compress_type=ZIP_DEFLATED)
    entry = ZipInfo(plugin.name + "/LICENSE")
    entry.external_attr = 0o100644 << 16
    archive.writestr(entry, (repository / "LICENSE").read_bytes(), compress_type=ZIP_DEFLATED)
