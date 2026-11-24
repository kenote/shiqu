import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CookieError, parseCookieFile } from '../src/services/cookies.js';

const HEADER = '# Netscape HTTP Cookie File\n';

test('值可以为空的 cookie 行按 7 列保留（回归：.qq.com _qimei_q36）', () => {
  const text = `${HEADER}.qq.com\tTRUE\t/\tFALSE\t1826263033\t_qimei_q36\t\n`;
  const { domains, normalized } = parseCookieFile(text);

  assert.equal(domains, 1);
  const line = normalized.split('\n').find((item) => item.includes('_qimei_q36'));
  assert.ok(line, '空值行丢了');
  const parts = line.split('\t');
  assert.equal(parts.length, 7);
  assert.equal(parts[6], '');
});

test('空值行后面还有别的 cookie 时，行号不错位', () => {
  const text = [
    HEADER.trimEnd(),
    '.a.com\tTRUE\t/\tFALSE\t1\tA\tx',
    '.qq.com\tTRUE\t/\tFALSE\t2\tB\t',
    '.b.com\tTRUE\t/\tFALSE\t3\tC\ty',
    '',
  ].join('\n');
  const { domains, normalized } = parseCookieFile(text);
  assert.equal(domains, 3);
  assert.equal(normalized.split('\n').filter((line) => line && !line.startsWith('#')).length, 3);
});

test('#HttpOnly_ 不是注释，前缀要留住', () => {
  const text = `${HEADER}#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1800000000\tSID\tabc\n`;
  const { normalized } = parseCookieFile(text);
  assert.match(normalized, /^#HttpOnly_\.youtube\.com\t/m);
});

test('BOM + CRLF 也能解析', () => {
  const text = `\uFEFF# Netscape HTTP Cookie File\r\n.example.com\tTRUE\t/\tTRUE\t1893456000\tSID\tabc\r\n`;
  const { domains, normalized } = parseCookieFile(text);
  assert.equal(domains, 1);
  assert.doesNotMatch(normalized, /\r/);
});

test('JSON 导出（Cookie-Editor 数组）转成 Netscape，httpOnly 加前缀', () => {
  const text = JSON.stringify([
    {
      domain: '.youtube.com',
      name: 'SID',
      value: 'abc',
      path: '/',
      secure: true,
      httpOnly: true,
      expirationDate: 1800000000.5,
    },
  ]);
  const { domains, normalized } = parseCookieFile(text);
  assert.equal(domains, 1);
  assert.match(normalized, /^#HttpOnly_\.youtube\.com\tTRUE\t\/\tTRUE\t1800000000\tSID\tabc$/m);
});

test('空格分隔的行报错，带行号和域名前缀（不泄露 cookie 值）', () => {
  const lines = [
    HEADER.trimEnd(),
    ...Array.from({ length: 189 }, (_, index) => `.site${index}.com\tTRUE\t/\tFALSE\t1\tN${index}\tv`),
    '.qq.com TRUE / FALSE 1826263033 _qimei_q36 secretvalue',
    '',
  ];
  assert.throws(
    () => parseCookieFile(lines.join('\n')),
    (error: unknown) => {
      assert.ok(error instanceof CookieError);
      assert.match(error.message, /第 191 行不是 7 列（实际 1 列）（看起来是空格分隔的）/);
      assert.match(error.message, /"\.qq\.com"/);
      assert.doesNotMatch(error.message, /secretvalue/);
      return true;
    },
  );
});

test('值里带制表符（8 列）提前报错，而不是留给 yt-dlp', () => {
  const text = `${HEADER}.a.com\tTRUE\t/\tFALSE\t1\tN\tva\tvb\n`;
  assert.throws(() => parseCookieFile(text), /第 2 行不是 7 列（实际 8 列）/);
});

test('只有注释 / 空内容时报没有有效行', () => {
  assert.throws(() => parseCookieFile(`${HEADER}# 只有注释\n`), /没有有效的 cookie 行/);
});
