import type { KeyboardEvent, ReactNode } from 'react';
import { useId, useRef, useState } from 'react';

type SelectOption<T> = { value: T; label: string };

export type SelectGroup<T> = { label?: string; options: SelectOption<T>[] };

type SelectProps<T> = {
  label: ReactNode;
  value: T;
  groups: SelectGroup<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
};

/**
 * Themed replacement for `<select>`, whose popup can't be styled in every
 * browser yet (Firefox lacks `appearance: base-select`).
 */
export function Select<T extends string | number | null>({
  label,
  value,
  groups,
  onChange,
  disabled = false,
}: SelectProps<T>) {
  const id = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const options = groups.flatMap((group) => group.options);
  const selectedIndex = options.findIndex((option) => option.value === value);
  const optionId = (index: number) => `${id}-option-${index}`;

  const moveTo = (index: number) => {
    setActiveIndex(index);
    document
      .getElementById(optionId(index))
      ?.scrollIntoView({ block: 'nearest' });
  };

  const choose = (index: number) => {
    const option = options[index];
    if (option && index !== selectedIndex) onChange(option.value);
    listRef.current?.hidePopover();
  };

  const handleListKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const last = options.length - 1;

    if (e.key === 'ArrowDown') moveTo(Math.min(activeIndex + 1, last));
    else if (e.key === 'ArrowUp') moveTo(Math.max(activeIndex - 1, 0));
    else if (e.key === 'Home') moveTo(0);
    else if (e.key === 'End') moveTo(last);
    else if (e.key === 'Enter' || e.key === ' ') choose(activeIndex);
    else if (e.key === 'Tab') {
      // Focus returns to the trigger, and the browser tabs on from there.
      listRef.current?.hidePopover();
      return;
    } else if (e.key.length === 1) {
      // Typing a character cycles through the options starting with it.
      const matches = options.flatMap((option, index) =>
        option.label.toLowerCase().startsWith(e.key.toLowerCase())
          ? [index]
          : [],
      );
      const next = matches.find((index) => index > activeIndex) ?? matches[0];
      if (next !== undefined) moveTo(next);
    } else return;

    e.preventDefault();
  };

  return (
    <div className="input-group select">
      <label id={`${id}-label`} htmlFor={id} className="label-with-tooltip">
        {label}
      </label>
      <button
        type="button"
        id={id}
        className="select-trigger"
        popoverTarget={`${id}-list`}
        aria-haspopup="listbox"
        aria-labelledby={`${id}-label ${id}-value`}
        disabled={disabled}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            e.currentTarget.click();
          }
        }}
      >
        <span id={`${id}-value`}>{options[selectedIndex]?.label}</span>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      <div
        ref={listRef}
        id={`${id}-list`}
        className="select-list"
        popover="auto"
        role="listbox"
        tabIndex={-1}
        aria-labelledby={`${id}-label`}
        aria-activedescendant={optionId(activeIndex)}
        onBeforeToggle={(e) => {
          if (e.newState === 'open') setActiveIndex(Math.max(selectedIndex, 0));
        }}
        onToggle={(e) => {
          if (e.newState !== 'open') return;
          e.currentTarget.focus({ preventScroll: true });
          moveTo(activeIndex);
        }}
        onKeyDown={handleListKeyDown}
      >
        {groups.map((group, groupIndex) => (
          // biome-ignore lint/a11y/useSemanticElements: groups listbox options, not form fields
          <div
            key={group.label ?? groupIndex}
            role="group"
            aria-label={group.label}
          >
            {group.label && (
              <div className="select-group-label" aria-hidden="true">
                {group.label}
              </div>
            )}
            {group.options.map((option) => {
              const index = options.indexOf(option);
              return (
                // biome-ignore lint/a11y/useKeyWithClickEvents: the listbox handles keys
                <div
                  key={option.value}
                  id={optionId(index)}
                  className={`select-option ${index === activeIndex ? 'active' : ''}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={index === selectedIndex}
                  onPointerMove={() => setActiveIndex(index)}
                  onClick={() => choose(index)}
                >
                  {option.label}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
