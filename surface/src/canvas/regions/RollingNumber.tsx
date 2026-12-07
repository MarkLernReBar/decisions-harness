import {useEffect, useRef} from 'react';
import {roll} from '../motion.ts';

// A count that rolls to its new number; the text changes first, the motion follows.
// Reduced motion: the number simply changes.
export function RollingNumber({value, className}: {value: number; className?: string}) {
  const ref = useRef<HTMLSpanElement>(null);
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (ref.current) roll(ref.current);
  }, [value]);
  return <span ref={ref} className={className ?? 'num'}>{value}</span>;
}
