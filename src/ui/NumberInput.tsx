import { useEffect, useRef, useState } from 'react';

type Props = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & {
  value: number;
  /** called with each whole number typed; the caller may clamp it */
  onValue: (n: number) => void;
};

/**
 * Number field that can be cleared and retyped. A plain controlled field that turns "" into a default
 * puts the default straight back, so deleting "90" and typing "60" gave "9060".
 * The text is kept as typed while the field has focus and tidied to the saved value when it loses it.
 */
export function NumberInput({ value, onValue, onFocus, onBlur, ...rest }: Props) {
  const [text, setText] = useState(String(value));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(String(value));
  }, [value]);
  return (
    <input
      {...rest}
      type="number"
      value={text}
      onFocus={(e) => {
        focused.current = true;
        onFocus?.(e);
      }}
      onBlur={(e) => {
        focused.current = false;
        setText(String(value));
        onBlur?.(e);
      }}
      onChange={(e) => {
        setText(e.target.value);
        const n = parseInt(e.target.value, 10);
        if (Number.isFinite(n)) onValue(n);
      }}
    />
  );
}
