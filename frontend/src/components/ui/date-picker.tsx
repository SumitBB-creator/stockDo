"use client"

import * as React from "react"
import { format, parseISO } from "date-fns"
import { Calendar as CalendarIcon } from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"

export interface DatePickerProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> {
  value?: string; // Expects yyyy-MM-dd
  onChange?: any;
}

export const DatePicker = React.forwardRef<HTMLButtonElement, DatePickerProps>(
  ({ value, onChange, className, disabled, id, max, min, ...props }, ref) => {
    // Attempt to parse existing string date
    const date = value ? parseISO(value) : undefined;
    const maxDate = typeof max === 'string' && max ? parseISO(max) : undefined;
    const minDate = typeof min === 'string' && min ? parseISO(min) : undefined;

    const calendarDisabled = React.useMemo(() => {
      if (disabled) return true;
      const matchers: any[] = [];
      if (maxDate && !isNaN(maxDate.getTime())) matchers.push({ after: maxDate });
      if (minDate && !isNaN(minDate.getTime())) matchers.push({ before: minDate });
      return matchers.length > 0 ? matchers : undefined;
    }, [disabled, maxDate, minDate]);

    return (
      <Popover>
        <PopoverTrigger asChild>
          <Button
            ref={ref}
            variant={"outline"}
            id={id}
            className={cn(
              "w-full justify-start text-left font-normal flex h-10 px-3 py-2",
              !date && "text-muted-foreground",
              className
            )}
            disabled={disabled}
          >
            <CalendarIcon className="mr-2 h-4 w-4" />
            {date && !isNaN(date.getTime()) ? format(date, "dd/MM/yyyy") : <span>Pick a date</span>}
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-auto p-0" align="start">
          <Calendar
            mode="single"
            selected={date}
            onSelect={(newDate) => {
              if (onChange && newDate) {
                // Emulate standard input onChange event
                onChange({ target: { value: format(newDate, 'yyyy-MM-dd') } })
              }
            }}
            disabled={calendarDisabled}
            initialFocus
          />
        </PopoverContent>
      </Popover>
    )
  }
)

DatePicker.displayName = "DatePicker"
