/** 下载 public/ 里的二进制文件。构建时压成了 gzip（tools/shrink.mjs）的按开头两个字节认出来并解压。 */
export async function fetchPacked(path: string) {
  const response = await fetch(`${import.meta.env.BASE_URL}${path}`);
  if (!response.ok) throw new Error(`${path} 下载失败：${response.status}`);
  const data = await response.arrayBuffer();
  if (new Uint16Array(data, 0, 1)[0] !== 0x8b1f) return data;
  return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}
