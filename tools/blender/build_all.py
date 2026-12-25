"""一次生成全部模型。

  blender -b --factory-startup --python-exit-code 1 -P tools/blender/build_all.py
  或（无需安装 Blender 应用）: python tools/blender/build_all.py   # 需 pip 包 bpy==5.3.1

可在 `--` 之后列出模块名只重建其中几个，例如 `-- lookout tower`。
"""
import importlib
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

MODULES = ['materials', 'sky_clouds', 'lookout', 'tower', 'characters', 'nimbus', 'sanctuary', 'timechamber']

if __name__ == '__main__':
    if '--' in sys.argv:
        picked = sys.argv[sys.argv.index('--') + 1:]
    else:
        picked = [] if bpy.app.binary_path else sys.argv[1:]
    print(f'[models] Blender {bpy.app.version_string}')
    for name in picked or MODULES:
        importlib.import_module(name).build()
