import { useMemo, useRef, useState } from 'react';

const cellSelector = '[data-submission-cell]';
const arrowOffsets = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };

function selectedCell(target) {
  if (target.closest('button')) return null;
  return target.closest(cellSelector);
}

function cellPosition(cell) {
  return [cell.parentElement.sectionRowIndex, cell.cellIndex];
}

function rectangle([startRow, startColumn], [endRow, endColumn]) {
  return {
    top: Math.min(startRow, endRow), bottom: Math.max(startRow, endRow),
    left: Math.min(startColumn, endColumn), right: Math.max(startColumn, endColumn),
  };
}

function spreadsheetCell(text) {
  const safe = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/u.test(text) ? "'" + text : text;
  return /["\t\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
}

export function useInboxSelection(rows, columns, table, onOpen, reveal) {
  const view = useMemo(() => JSON.stringify([rows.map(row => row.id), columns.map(column => column.id)]), [rows, columns]);
  const [saved, setSelection] = useState(null);
  const [copied, setCopied] = useState(null);
  const pointer = useRef(null);
  const selection = saved?.view === view ? saved : null;
  const range = selection && rectangle(selection.anchor, selection.active);
  const count = range ? (range.bottom - range.top + 1) * (range.right - range.left + 1) : 0;
  const focused = selection?.active ?? [0, 0];

  function setRange(anchor, active) {
    setSelection({ view, anchor, active });
    setCopied(null);
  }

  function select(position, extend, origin = position) {
    setRange(extend ? selection?.anchor ?? origin : position, position);
  }

  function focusCell([row, column], scroll) {
    const cell = table.current?.tBodies[0]?.rows[row]?.cells[column];
    cell?.focus({ preventScroll: !scroll });
    if (scroll && cell) reveal(cell);
  }

  function clipboardText() {
    return rows.slice(range.top, range.bottom + 1).map(row =>
      row.cells.slice(range.left, range.right + 1).map(spreadsheetCell).join('\t')).join('\n');
  }

  async function copySelection() {
    if (!range) return;
    try {
      await navigator.clipboard.writeText(clipboardText());
      setCopied({ selection, status: count === 1 ? 'Copied one cell.' : `Copied ${count.toLocaleString()} cells.` });
    } catch {
      setCopied({ selection, status: 'Copy couldn’t access the clipboard. Select a cell and use your keyboard’s copy shortcut.' });
    }
  }

  function onCopy(event) {
    const cell = selectedCell(event.target);
    if (!cell || !event.clipboardData) return;
    event.preventDefault();
    if (!range) {
      const [row, column] = cellPosition(cell);
      event.clipboardData.setData('text/plain', spreadsheetCell(rows[row].cells[column]));
      return;
    }
    event.clipboardData.setData('text/plain', clipboardText());
    setCopied({ selection, status: count === 1 ? 'Copied one cell.' : `Copied ${count.toLocaleString()} cells.` });
  }

  function onKeyDown(event) {
    const cell = selectedCell(event.target);
    if (!cell || event.altKey || event.defaultPrevented) return;
    const [row, column] = cellPosition(cell);
    const endRow = rows.length - 1;
    const endColumn = columns.length - 1;
    const command = event.metaKey || event.ctrlKey;
    const { key, shiftKey } = event;
    const offsets = Object.hasOwn(arrowOffsets, key) ? arrowOffsets[key] : null;
    let next;

    if (offsets) {
      const [vertical, horizontal] = offsets;
      next = [
        command && vertical !== 0 ? (vertical < 0 ? 0 : endRow) : Math.min(endRow, Math.max(0, row + vertical)),
        command && horizontal !== 0 ? (horizontal < 0 ? 0 : endColumn) : Math.min(endColumn, Math.max(0, column + horizontal)),
      ];
    } else if (key === 'Home' || key === 'End') {
      const end = key === 'End';
      next = [command ? (end ? endRow : 0) : row, end ? endColumn : 0];
    }

    if (next) {
      event.preventDefault();
      select(next, shiftKey, [row, column]);
      focusCell(next, true);
    } else if (command && key.toLowerCase() === 'a') {
      event.preventDefault();
      setRange([0, 0], [endRow, endColumn]);
      focusCell([endRow, endColumn], false);
    } else if (key === ' ' && (shiftKey || command)) {
      event.preventDefault();
      const start = shiftKey ? [row, 0] : [0, column];
      const end = shiftKey ? [row, endColumn] : [endRow, column];
      setRange(start, end);
      focusCell(end, false);
    } else if (key === 'Escape' && selection) {
      setSelection(null);
      setCopied(null);
    } else if (key === 'Enter' && !command) {
      event.preventDefault();
      onOpen(rows[row].id);
    }
  }

  function onPointerDown(event) {
    const cell = selectedCell(event.target);
    if (!cell || event.pointerType !== 'mouse' || event.button !== 0 || event.ctrlKey) return;
    event.preventDefault();
    const position = cellPosition(cell);
    const anchor = event.shiftKey ? selection?.anchor ?? position : position;
    pointer.current = { id: event.pointerId, anchor, view };
    setRange(anchor, position);
    focusCell(position, false);
  }

  function onPointerOver(event) {
    const activePointer = pointer.current;
    if (!activePointer || activePointer.id !== event.pointerId || activePointer.view !== view || !(event.buttons & 1)) return;
    const cell = selectedCell(event.target);
    if (!cell || cell.contains(event.relatedTarget)) return;
    const position = cellPosition(cell);
    setRange(activePointer.anchor, position);
    focusCell(position, false);
  }

  function releasePointer(event) {
    if (pointer.current?.id === event.pointerId) pointer.current = null;
  }

  function onClick(event) {
    const cell = selectedCell(event.target);
    if (!cell || event.nativeEvent.pointerType === 'mouse') return;
    const position = cellPosition(cell);
    select(position, event.shiftKey);
    focusCell(position, false);
  }

  return {
    count,
    status: copied && copied.selection === selection ? copied.status
      : count > 0 ? `${count.toLocaleString()} ${count === 1 ? 'cell' : 'cells'} selected.` : '',
    copySelection,
    cellProps(row, column) {
      const current = focused[0] === row && focused[1] === column;
      const inRange = range && range.top <= row && row <= range.bottom && range.left <= column && column <= range.right;
      return {
        tabIndex: current ? 0 : -1,
        'data-submission-cell': '',
        'data-cell-selection': inRange ? (current ? 'current' : 'range') : undefined,
      };
    },
    tableProps: { onKeyDown, onCopy, onPointerDown, onPointerOver, onPointerUp: releasePointer,
      onPointerCancel: releasePointer, onPointerLeave: releasePointer, onClick },
  };
}
