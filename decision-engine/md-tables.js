// Markdown pipe tables, parsed once for every gate that checks a table's rows.

// Split one table line into trimmed cells: "| a | b |" -> ["a", "b"].
function cellsOf(line) {
  return String(line).trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
}

// Tables in a section: [{ header, columns, rows, cells }] where header/rows are
// the raw lines, columns the header cells and cells the rows as cell arrays.
function parseTables(content) {
  const tables = [];
  let current = null;
  for (const raw of String(content || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!/^\|.*\|$/.test(line)) { current = null; continue; }
    if (/^\|[\s:|-]+\|$/.test(line)) continue;
    if (!current) {
      current = { header: line, columns: cellsOf(line), rows: [], cells: [] };
      tables.push(current);
    } else {
      current.rows.push(line);
      current.cells.push(cellsOf(line));
    }
  }
  return tables;
}

// Index of the first column whose header matches the pattern, or -1.
function columnIndex(table, re) {
  return table.columns.findIndex((c) => re.test(c));
}

module.exports = { parseTables, cellsOf, columnIndex };
