/** 文件名规则：跨平台都安全（Windows 客户端会直接把非法名抛回来） */

const FORBIDDEN = /[/\\:*?"<>|\u0000-\u001f\u007f]/;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

export class InvalidNameError extends Error {
  override name = 'InvalidNameError';
}

export function validateName(raw: string): string {
  // Finder 发 NFD，统一成 NFC，否则同一个名字看起来一样却建出两个节点
  const name = raw.normalize('NFC');

  if (name.length === 0) throw new InvalidNameError('文件名不能为空');
  if (Buffer.byteLength(name, 'utf8') > 255) throw new InvalidNameError('文件名超过 255 字节');
  if (name === '.' || name === '..') throw new InvalidNameError('文件名不能是 . 或 ..');
  if (FORBIDDEN.test(name)) throw new InvalidNameError('文件名包含非法字符（/ \\ : * ? " < > | 或控制字符）');
  if (name.endsWith('.') || name.endsWith(' ')) {
    throw new InvalidNameError('文件名不能以点或空格结尾（Windows 会截断）');
  }
  if (WINDOWS_RESERVED.test(name)) {
    throw new InvalidNameError('文件名是 Windows 保留名（CON/PRN/AUX/NUL/COM1-9/LPT1-9）');
  }
  return name;
}
