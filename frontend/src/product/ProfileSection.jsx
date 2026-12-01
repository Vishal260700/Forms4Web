import { ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';

export default function ProfileSection({ id, title, icon: Icon, lazy = false, initiallyOpen = false, children }) {
  const { hash } = useLocation();
  const linked = hash === `#${id}`;
  const [open, setOpen] = useState(linked || initiallyOpen);
  const summary = useRef(null);

  useEffect(() => {
    if (!linked) return;
    setOpen(true);
    const frame = window.requestAnimationFrame(() => {
      summary.current?.scrollIntoView({ block: 'nearest' });
      summary.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [linked]);

  return <details id={id} className="profile-disclosure" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary ref={summary}>
      <Icon size={19} aria-hidden="true" />{title}<ChevronDown size={17} aria-hidden="true" />
    </summary>
    {(open || !lazy) && children}
  </details>;
}
