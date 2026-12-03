#!/bin/sh
set -e
cd "$(dirname "$0")"
swiftc -O QuickTalkPasteHelper.swift -o QuickTalkPasteHelper
echo "built $(pwd)/QuickTalkPasteHelper"
