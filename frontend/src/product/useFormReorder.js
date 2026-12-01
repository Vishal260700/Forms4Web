import { useEffect, useId, useRef, useState } from 'react';

const dragDistance = 6;
const scrollEdge = 72;

export function useFormReorder(forms, busy, onStart, onDrop) {
  const table = useRef(null);
  const drag = useRef(null);
  const frame = useRef(0);
  const helpId = useId();
  const [preview, setPreview] = useState(null);
  const [announcement, setAnnouncement] = useState('');

  useEffect(() => () => {
    window.cancelAnimationFrame(frame.current);
    drag.current = null;
  }, []);

  function positionLabel(form, index) {
    return `${form.name}, position ${index + 1} of ${forms.length}.`;
  }

  function showMove(current, index) {
    if (!forms[index] || current.position === index) return;
    const target = index === current.initial ? null : {
      id: forms[index].id, placement: index < current.initial ? 'before' : 'after',
    };
    current.position = index;
    current.target = target;
    setPreview({ id: current.form.id, target });
    setAnnouncement(positionLabel(current.form, index));
  }

  function end(commit, { announceCancel = true } = {}) {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    window.cancelAnimationFrame(frame.current);
    frame.current = 0;
    if (current.pointerId !== undefined && current.handle.hasPointerCapture(current.pointerId)) {
      current.handle.releasePointerCapture(current.pointerId);
    }
    setPreview(null);
    if (commit && current.target) {
      setAnnouncement('');
      onDrop(current.form.id, current.target.id, current.target.placement, current.pointerId === undefined ? current.handle : null);
    } else if (current.started && announceCancel) {
      setAnnouncement(`Reordering canceled. ${positionLabel(current.form, current.initial)}`);
    } else if (current.started) {
      setAnnouncement(positionLabel(current.form, current.initial));
    }
  }

  function keyboardPickup(form, index, handle) {
    if (busy || drag.current?.pointerId !== undefined) return;
    if (drag.current) {
      end(true, { announceCancel: false });
      return;
    }
    onStart();
    drag.current = { form, handle, initial: index, position: index, started: true };
    setPreview({ id: form.id, target: null });
    setAnnouncement(`Picked up ${positionLabel(form, index)}`);
  }

  function keyboard(event, form, index) {
    const current = drag.current;
    const { key } = event;
    if (key === ' ' || key === 'Enter') {
      event.preventDefault();
      if (!event.repeat) keyboardPickup(form, index, event.currentTarget);
      return;
    }
    if (!current || current.form.id !== form.id) return;
    if (key === 'Escape') {
      event.preventDefault();
      end(false);
      return;
    }
    if (current.pointerId !== undefined) return;
    let next;
    if (key === 'ArrowUp') next = Math.max(0, current.position - 1);
    if (key === 'ArrowDown') next = Math.min(forms.length - 1, current.position + 1);
    if (key === 'Home') next = 0;
    if (key === 'End') next = forms.length - 1;
    if (next === undefined) return;
    event.preventDefault();
    showMove(current, next);
    table.current?.tBodies[0]?.rows[next]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function movePointer(current, x, y) {
    const hit = document.elementFromPoint(x, y);
    if (!hit || !table.current?.contains(hit)) {
      showMove(current, current.initial);
      return;
    }
    const row = hit.closest('tr[data-form-row]');
    if (!row || !row.parentElement?.matches('tbody')) return;
    const index = row.sectionRowIndex;
    const rect = row.getBoundingClientRect();
    const separator = index + Number(y >= (rect.top + rect.bottom) / 2);
    showMove(current, separator - Number(separator > current.initial));
  }

  function scrollDrag() {
    frame.current = 0;
    const current = drag.current;
    if (!current?.started || current.pointerId === undefined) return;
    const { x, y } = current;
    if (y < 0 || y >= window.innerHeight) return;
    const up = Math.max(0, scrollEdge - y);
    const down = Math.max(0, y - (window.innerHeight - scrollEdge));
    const distance = Math.round((down - up) / 4);
    if (!distance) return;
    const before = window.scrollY;
    window.scrollBy({ top: distance, behavior: 'instant' });
    if (window.scrollY !== before) {
      movePointer(current, x, y);
      frame.current = window.requestAnimationFrame(scrollDrag);
    }
  }

  function pointerDown(event, form, index) {
    if (busy || drag.current || !event.isPrimary || event.button !== 0) return;
    const { pointerId, clientX: x, clientY: y, currentTarget: handle } = event;
    handle.setPointerCapture(pointerId);
    drag.current = { pointerId, form, handle, initial: index, position: index, startX: x, startY: y, started: false };
  }

  function pointerMove(event) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const { clientX: x, clientY: y } = event;
    if (!current.started) {
      if (Math.hypot(x - current.startX, y - current.startY) < dragDistance) return;
      current.started = true;
      onStart();
      current.handle.focus({ preventScroll: true });
      setPreview({ id: current.form.id, target: null });
    }
    current.x = x;
    current.y = y;
    movePointer(current, x, y);
    if (!frame.current) frame.current = window.requestAnimationFrame(scrollDrag);
  }

  function pointerUp(event) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    if (current.started) movePointer(current, event.clientX, event.clientY);
    end(current.started, { announceCancel: false });
  }

  function cancelPointer(event) {
    if (drag.current?.pointerId === event.pointerId) end(false);
  }

  return {
    table, preview, announcement, helpId,
    handleProps(form, index) {
      return {
        'aria-label': `Reorder ${form.name}`,
        'aria-describedby': helpId,
        'aria-pressed': preview?.id === form.id,
        'aria-disabled': busy,
        onKeyDown: event => keyboard(event, form, index),
        onClick: event => {
          if (event.detail === 0) keyboardPickup(form, index, event.currentTarget);
        },
        onBlur: () => {
          if (drag.current?.form.id === form.id && drag.current.pointerId === undefined) end(false);
        },
        onPointerDown: event => pointerDown(event, form, index),
        onPointerMove: pointerMove,
        onPointerUp: pointerUp,
        onPointerCancel: cancelPointer,
        onLostPointerCapture: cancelPointer,
      };
    },
  };
}
