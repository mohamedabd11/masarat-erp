'use client';

import { forwardRef, useId } from 'react';
import { cn } from '@/lib/utils';

interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string;
  error?: string;
  hint?: string;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, label, error, hint, id, ...props }, ref) => {
    const generatedId = useId();
    const inputId = id ?? generatedId;

    return (
      <div className="space-y-1">
        {label && (
          <label htmlFor={inputId} className="block text-sm font-medium text-content-secondary">
            {label}
            {props.required && <span className="text-red-500 ms-1">*</span>}
          </label>
        )}
        <textarea
          ref={ref}
          id={inputId}
          aria-invalid={error ? true : props['aria-invalid']}
          aria-describedby={error || hint ? `${inputId}-description` : props['aria-describedby']}
          className={cn(
            'block w-full rounded-lg border bg-surface-card text-content-primary text-sm',
            'px-3.5 py-2.5 resize-y',
            'placeholder:text-content-muted',
            'focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-transparent',
            'disabled:bg-surface-elevated disabled:text-content-secondary disabled:cursor-not-allowed',
            'transition-colors duration-150',
            error ? 'border-red-400 focus:ring-red-400' : 'border-surface-border',
            className
          )}
          {...props}
        />
        {error && <p id={`${inputId}-description`} role="alert" className="text-xs text-red-600">{error}</p>}
        {hint && !error && <p id={`${inputId}-description`} className="text-xs text-content-secondary">{hint}</p>}
      </div>
    );
  }
);

Textarea.displayName = 'Textarea';
