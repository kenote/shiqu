import DOMPurify from 'dompurify';
import { useEffect, useState } from 'react';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const MAX_BYTES = 30 * 1024 * 1024;
const MAX_ROWS = 500;
const MAX_COLS = 40;

type Kind = 'docx' | 'xlsx';

/** 只认 .docx / .xlsx；老格式 .doc / .xls 让用户下载 */
function officeKind(name: string, mime: string): Kind | null {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  if (ext === 'docx' || mime === DOCX_MIME) return 'docx';
  if (ext === 'xlsx' || mime === XLSX_MIME) return 'xlsx';
  return null;
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${value.getFullYear()}/${pad(value.getMonth() + 1)}/${pad(value.getDate())}`;
  }
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return String(value);
}

/**
 * Word / Excel 预览：都在浏览器里解析，不经过服务端转换。
 * - .docx 用 mammoth 转 HTML（DOMPurify 消毒后插入）
 * - .xlsx 用 read-excel-file 读成二维数组再渲染表格
 * 依赖按需动态加载，不打开预览就不会下载这两个包。
 */
export default function OfficePreview({
  url,
  name,
  mime,
  size,
}: {
  url: string;
  name: string;
  mime: string;
  size?: number;
}) {
  const kind = officeKind(name, mime);
  const [html, setHtml] = useState<string | null>(null);
  const [sheets, setSheets] = useState<{ name: string; rows: unknown[][] }[] | null>(null);
  const [active, setActive] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!kind) return;
    if (size && size > MAX_BYTES) {
      setError('文件超过 30MB，浏览器预览会很慢，请下载后查看');
      return;
    }

    let alive = true;
    setLoading(true);
    setError(null);
    setHtml(null);
    setSheets(null);
    setActive(0);

    void (async () => {
      try {
        const response = await fetch(url, { credentials: 'same-origin' });
        if (!response.ok) throw new Error(`读取失败（${response.status}）`);
        const buffer = await response.arrayBuffer();
        if (!alive) return;

        if (kind === 'docx') {
          const mammoth = (await import('mammoth')).default;
          const result = await mammoth.convertToHtml({ arrayBuffer: buffer });
          if (!alive) return;
          setHtml(
            DOMPurify.sanitize(result.value, {
              USE_PROFILES: { html: true },
              FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select', 'option'],
              FORBID_ATTR: ['style'],
            }),
          );
        } else {
          const readExcelFile = (await import('read-excel-file/browser')).default;
          const parsed = await readExcelFile(buffer);
          if (!alive) return;
          setSheets(parsed.map((item) => ({ name: item.sheet, rows: item.data })));
        }
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : '无法解析这个文件');
      } finally {
        if (alive) setLoading(false);
      }
    })();

    return () => {
      alive = false;
    };
  }, [kind, url, size]);

  if (!kind) return null;

  if (error) {
    return <p className="w-full py-10 text-center text-sm text-slate-600 dark:text-slate-400">{error}</p>;
  }
  if (loading) {
    return <p className="w-full py-10 text-center text-sm text-slate-500">正在解析文件…</p>;
  }

  if (kind === 'docx') {
    return (
      <div className="w-full rounded-lg bg-white px-6 py-6 shadow-sm dark:bg-ink-900 sm:px-10">
        <div className="md-body docx-body" dangerouslySetInnerHTML={{ __html: html ?? '' }} />
      </div>
    );
  }

  const current = sheets?.[active];
  const rows = current?.rows ?? [];
  const truncatedRows = rows.length > MAX_ROWS;
  const truncatedCols = rows.some((row) => row.length > MAX_COLS);

  return (
    <div className="flex w-full flex-col gap-2">
      {sheets && sheets.length > 1 && (
        <div className="flex flex-wrap gap-1">
          {sheets.map((sheet, index) => (
            <button
              key={sheet.name}
              type="button"
              onClick={() => setActive(index)}
              className={`rounded-md px-2.5 py-1 text-[11px] ${
                index === active
                  ? 'bg-sky-500 text-slate-950'
                  : 'border border-slate-200 text-slate-600 hover:bg-slate-900/5 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5'
              }`}
            >
              {sheet.name}
            </button>
          ))}
        </div>
      )}

      <div className="max-h-[65vh] overflow-auto rounded-lg border border-slate-200 bg-white dark:border-white/10 dark:bg-ink-900">
        {rows.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-slate-500">这个工作表是空的</p>
        ) : (
          <table className="min-w-full border-collapse text-xs">
            <tbody>
              {rows.slice(0, MAX_ROWS).map((row, rowIndex) => (
                <tr
                  key={rowIndex}
                  className={
                    rowIndex === 0
                      ? 'bg-slate-100 font-medium text-slate-800 dark:bg-white/10 dark:text-slate-100'
                      : 'odd:bg-white even:bg-slate-50/60 dark:odd:bg-ink-900 dark:even:bg-white/[0.03]'
                  }
                >
                  {row.slice(0, MAX_COLS).map((cell, cellIndex) => (
                    <td
                      key={cellIndex}
                      className="whitespace-pre-wrap border border-slate-200 px-2.5 py-1 align-top text-slate-700 dark:border-white/10 dark:text-slate-300"
                    >
                      {formatCell(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {(truncatedRows || truncatedCols) && (
        <p className="text-[11px] text-slate-500">
          内容较大，只显示前 {MAX_ROWS} 行 / {MAX_COLS} 列，完整内容请下载查看。
        </p>
      )}
    </div>
  );
}
