"use client"

import * as React from "react"
import { Check, ChevronDown } from "lucide-react"

import { cn } from "@/lib/utils"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"

export interface ComboboxOption {
  value: string
  label?: string
  keywords?: string[]
  disabled?: boolean
}

export interface ComboboxGroup {
  label?: string
  options: ComboboxOption[]
}

export interface ComboboxProps {
  value: string
  onValueChange: (value: string) => void
  options?: ComboboxOption[]
  groups?: ComboboxGroup[]
  placeholder?: string
  searchPlaceholder?: string
  emptyText?: string
  disabled?: boolean
  size?: "sm" | "default"
  align?: "start" | "center" | "end"
  triggerClassName?: string
  contentClassName?: string
  itemClassName?: string
  title?: string
  ariaLabel?: string
  trigger?: React.ReactNode
}

export function Combobox({
  value,
  onValueChange,
  options,
  groups,
  placeholder = "请选择",
  searchPlaceholder = "搜索…",
  emptyText = "无匹配项",
  disabled = false,
  size = "default",
  align = "start",
  triggerClassName,
  contentClassName,
  itemClassName,
  title,
  ariaLabel,
  trigger,
}: ComboboxProps) {
  const [open, setOpen] = React.useState(false)
  const listId = React.useId()
  const inputRef = React.useRef<HTMLInputElement>(null)

  const resolvedGroups = React.useMemo<ComboboxGroup[]>(() => {
    if (groups && groups.length > 0) {
      return groups.filter((group) => group.options.length > 0)
    }
    if (options && options.length > 0) {
      return [{ options }]
    }
    return []
  }, [groups, options])

  const selectedLabel = React.useMemo(() => {
    if (!value) return ""
    for (const group of resolvedGroups) {
      const matched = group.options.find((opt) => opt.value === value)
      if (matched) return matched.label ?? matched.value
    }
    return value
  }, [resolvedGroups, value])

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild disabled={disabled}>
        {trigger ? (
          trigger
        ) : (
          <button
            type="button"
            role="combobox"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            aria-label={ariaLabel}
            disabled={disabled}
            title={title}
            className={cn(
              "flex items-center justify-between gap-1.5 whitespace-nowrap rounded-md border border-input bg-card px-2.5 text-foreground shadow-sm",
              "transition-[border-color,box-shadow] duration-150 hover:border-foreground/20",
              "focus-visible:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/25",
              "disabled:cursor-not-allowed disabled:bg-muted/50 disabled:opacity-60",
              size === "sm" ? "h-8 text-[13px]" : "h-9 text-sm",
              !value && "text-muted-foreground/70",
              triggerClassName
            )}
          >
            <span className="min-w-0 truncate">
              {value ? selectedLabel : placeholder}
            </span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent
        align={align}
        className={cn(
          "w-auto min-w-[max(var(--radix-popover-trigger-width),13rem)] max-w-[20rem] p-0",
          contentClassName
        )}
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          inputRef.current?.focus()
        }}
      >
        <Command>
          <CommandInput ref={inputRef} placeholder={searchPlaceholder} />
          <CommandList id={listId}>
            <CommandEmpty>{emptyText}</CommandEmpty>
            {resolvedGroups.map((group, groupIndex) => (
              <React.Fragment key={group.label ?? `group-${groupIndex}`}>
                {groupIndex > 0 && <CommandSeparator />}
                <CommandGroup heading={group.label}>
                  {group.options.map((option) => {
                    const label = option.label ?? option.value
                    const isSelected = value === option.value
                    const keywords = [
                      ...(option.label && option.label !== option.value
                        ? [option.label]
                        : []),
                      ...(option.keywords ?? []),
                    ]
                    return (
                      <CommandItem
                        key={option.value}
                        value={option.value}
                        keywords={keywords.length > 0 ? keywords : undefined}
                        disabled={option.disabled}
                        className={cn("whitespace-nowrap", itemClassName)}
                        onSelect={() => {
                          onValueChange(option.value)
                          setOpen(false)
                        }}
                      >
                        <span className="min-w-0 flex-1 truncate" title={label}>
                          {label}
                        </span>
                        <Check
                          className={cn(
                            "ml-auto h-3.5 w-3.5 shrink-0 text-primary",
                            isSelected ? "opacity-100" : "opacity-0"
                          )}
                        />
                      </CommandItem>
                    )
                  })}
                </CommandGroup>
              </React.Fragment>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
