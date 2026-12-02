"use client"

import * as React from "react"
import { cn } from "@/lib/utils"

// Context to pass value/onValueChange down from Select to SelectTrigger
interface SelectContextValue {
  value?: string
  onValueChange?: (value: string) => void
  children?: React.ReactNode // SelectContent children (options)
}
const SelectContext = React.createContext<SelectContextValue>({})

interface SelectProps {
  value?: string
  onValueChange?: (value: string) => void
  children?: React.ReactNode
}

function flattenChildren(children: React.ReactNode): React.ReactElement[] {
  const result: React.ReactElement[] = []
  React.Children.forEach(children, (child) => {
    if (!React.isValidElement(child)) return
    if (child.type === React.Fragment) {
      const fragment = child as React.ReactElement<{ children?: React.ReactNode }>
      result.push(...flattenChildren(fragment.props.children))
      return
    }
    result.push(child)
  })
  return result
}

function Select({ value, onValueChange, children }: SelectProps) {
  let triggerChild: React.ReactNode = null
  let contentChild: React.ReactNode = null

  for (const child of flattenChildren(children)) {
    const type = child.type as { displayName?: string }
    if (type.displayName === "SelectTrigger") triggerChild = child
    if (type.displayName === "SelectContent") contentChild = child
  }

  return (
    <SelectContext.Provider value={{ value, onValueChange, children: contentChild }}>
      {triggerChild}
    </SelectContext.Provider>
  )
}

const SelectTrigger = React.forwardRef<
  HTMLSelectElement,
  React.SelectHTMLAttributes<HTMLSelectElement>
>(({ className, children: triggerChildren, onChange, value: propValue, ...props }, ref) => {
  const { value, onValueChange, children: contentChild } = React.useContext(SelectContext)

  // 从 SelectTrigger 子节点中的 SelectValue 提取 placeholder
  let placeholder: string | undefined
  for (const child of flattenChildren(triggerChildren)) {
    const type = child.type as { displayName?: string }
    if (type.displayName === "SelectValue") {
      const valProps = child.props as { placeholder?: string }
      if (valProps.placeholder) {
        placeholder = valProps.placeholder
      }
    }
  }

  // 从 SelectContent > SelectItem 递归展平提取 <option>
  const options: React.ReactElement[] = []
  if (React.isValidElement(contentChild)) {
    const content = contentChild as React.ReactElement<{ children?: React.ReactNode }>
    options.push(...flattenChildren(content.props.children))
  }

  const hasEmptyOption = options.some((opt) => {
    const optProps = opt.props as { value?: string | number | readonly string[] }
    return optProps.value === ""
  })

  const resolvedValue = value ?? propValue ?? ""

  return (
    <select
      ref={ref}
      value={resolvedValue}
      onChange={(e) => {
        onChange?.(e)
        onValueChange?.(e.target.value)
      }}
      className={cn(
        "flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      {...props}
    >
      {placeholder && !hasEmptyOption && (
        <option value="" disabled hidden>
          {placeholder}
        </option>
      )}
      {options}
    </select>
  )
})
SelectTrigger.displayName = "SelectTrigger"

const SelectContent = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ children }, ref) => <div ref={ref} style={{ display: "none" }}>{children}</div>
)
SelectContent.displayName = "SelectContent"

const SelectItem = React.forwardRef<HTMLOptionElement, React.OptionHTMLAttributes<HTMLOptionElement>>(
  ({ className: _className, children, ...props }, ref) => (
    <option ref={ref} {...props}>{children}</option>
  )
)
SelectItem.displayName = "SelectItem"

const SelectValue = React.forwardRef<HTMLSpanElement, React.HTMLAttributes<HTMLSpanElement> & { placeholder?: string }>(
  (_props, _ref) => null // rendered inside select natively; placeholder extracted by SelectTrigger
)
SelectValue.displayName = "SelectValue"

export { Select, SelectContent, SelectItem, SelectTrigger, SelectValue }
