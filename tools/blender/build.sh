#!/bin/sh
# 生成 public/models/*.glb 与 public/textures/*.ktx2。依次尝试：$BLENDER、项目内 .venv 的 bpy、系统 Blender。
# 参数为模块名（可省略），例如: npm run models -- lookout tower
set -eu
cd "$(dirname "$0")/../.."
script=tools/blender/build_all.py
if [ -n "${BLENDER:-}" ]; then
  "$BLENDER" -b --factory-startup --python-exit-code 1 -P "$script" -- "$@"
elif [ -x .venv/bin/python ]; then
  .venv/bin/python "$script" "$@"
elif [ -x /Applications/Blender.app/Contents/MacOS/Blender ]; then
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python-exit-code 1 -P "$script" -- "$@"
else
  blender -b --factory-startup --python-exit-code 1 -P "$script" -- "$@"
fi
# 重建过贴图时压缩成 KTX2
case " $* " in
  "  " | *" materials "* | *" sky_clouds "*) node tools/textures.mjs ;;
esac
