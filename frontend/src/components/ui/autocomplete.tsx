"use client"

import * as React from "react"
import { Check, Search } from "lucide-react"

import { cn } from "@/lib/utils"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverAnchor } from "@/components/ui/popover"

export interface AutocompleteItem {
    value: string;
    label: string;
    subLabel?: string;
    tertiaryLabel?: string;
}

interface AutocompleteProps {
    id?: string;
    items: AutocompleteItem[];
    value?: string;
    onChange: (value: string) => void;
    placeholder?: string;
    className?: string;
    disabled?: boolean;
    emptyMessage?: string;
    isOptionDisabled?: (value: string) => boolean;
}

export const Autocomplete = React.forwardRef<HTMLInputElement, AutocompleteProps>(({
    id,
    items,
    value,
    onChange,
    placeholder = "Search...",
    className,
    disabled = false,
    emptyMessage = "No results found.",
    isOptionDisabled
}, ref) => {
    const [open, setOpen] = React.useState(false)
    const [searchQuery, setSearchQuery] = React.useState("")
    const [isFocused, setIsFocused] = React.useState(false)
    const [highlightedIndex, setHighlightedIndex] = React.useState(0)
    const anchorRef = React.useRef<HTMLDivElement>(null)
    const itemRefs = React.useRef<(HTMLLIElement | null)[]>([])
    const justSelectedRef = React.useRef(false)

    const getFullText = (item: AutocompleteItem) => {
        return [item.label, item.subLabel, item.tertiaryLabel]
            .filter(Boolean)
            .join(' - ')
    }

    // Sync input with selected value on mount or external value change
    React.useEffect(() => {
        if (value) {
            const selected = items.find(item => item.value === value)
            if (selected) {
                if (!isFocused) {
                    setSearchQuery(getFullText(selected))
                }
            } else {
                setSearchQuery("")
            }
        } else {
            if (!isFocused) {
                setSearchQuery("")
            }
        }
    }, [value, items, isFocused])

    // Local filtering
    const filteredItems = React.useMemo(() => {
        if (!searchQuery) return items;
        const lowerQuery = searchQuery.toLowerCase();
        
        return items.filter(item =>
            item.label.toLowerCase().startsWith(lowerQuery) ||
            (item.subLabel && item.subLabel.toLowerCase().startsWith(lowerQuery)) ||
            (item.tertiaryLabel && item.tertiaryLabel.toLowerCase().startsWith(lowerQuery))
        );
    }, [items, searchQuery])

    // "Show the dropdown only when the input is focused and has at least one character typed."
    const shouldShowDropdown = isFocused && searchQuery.length >= 1;

    React.useEffect(() => {
        if (shouldShowDropdown) {
            setOpen(true)
        } else {
            setOpen(false)
        }
    }, [shouldShowDropdown])

    // Reset highlighted index when filtered list changes or dropdown opens
    React.useEffect(() => {
        const firstEnabled = filteredItems.findIndex(
            (item) => !(isOptionDisabled && isOptionDisabled(item.value))
        );
        setHighlightedIndex(firstEnabled >= 0 ? firstEnabled : 0);
    }, [filteredItems, isOptionDisabled])

    // Keep highlighted option visible when navigating via keyboard
    React.useEffect(() => {
        if (open && itemRefs.current[highlightedIndex]) {
            itemRefs.current[highlightedIndex]?.scrollIntoView({ block: 'nearest' });
        }
    }, [open, highlightedIndex])

    const handleSelect = (item: AutocompleteItem) => {
        justSelectedRef.current = true
        onChange(item.value)
        setSearchQuery(getFullText(item))
        setOpen(false)
        setIsFocused(false)
    }

    const moveHighlight = (step: 1 | -1) => {
        if (filteredItems.length === 0) return;
        let next = highlightedIndex;
        for (let i = 0; i < filteredItems.length; i++) {
            next = (next + step + filteredItems.length) % filteredItems.length;
            const candidate = filteredItems[next];
            if (!(isOptionDisabled && isOptionDisabled(candidate.value))) {
                setHighlightedIndex(next);
                return;
            }
        }
    }

    const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (!open && searchQuery.length >= 1) {
                setOpen(true);
            } else if (open) {
                moveHighlight(1);
            }
        } else if (e.key === 'ArrowUp') {
            if (open) {
                e.preventDefault();
                moveHighlight(-1);
            }
        } else if (e.key === 'Enter') {
            if (open && filteredItems.length > 0) {
                e.preventDefault();
                const targetItem = filteredItems[highlightedIndex] || filteredItems[0];
                if (targetItem && !(isOptionDisabled && isOptionDisabled(targetItem.value))) {
                    handleSelect(targetItem);
                }
            }
        } else if (e.key === 'Escape') {
            if (open) {
                e.preventDefault();
                setOpen(false);
                setIsFocused(false);
                revertSearchQuery();
            }
        }
    }

    const revertSearchQuery = React.useCallback(() => {
        const selected = items.find(i => i.value === value)
        if (selected) {
            setSearchQuery(getFullText(selected))
        } else {
            setSearchQuery("")
        }
    }, [items, value])

    // Calculate width of the anchor to constrain popover
    const contentWidth = anchorRef.current ? anchorRef.current.offsetWidth : undefined;

    return (
        <Popover open={open} onOpenChange={(o) => {
            if (!o) {
                setOpen(false)
                setIsFocused(false)
                revertSearchQuery()
            }
        }}>
            <PopoverAnchor asChild>
                <div ref={anchorRef} className={cn("relative w-full", className)}>
                    <Input
                        id={id}
                        ref={ref}
                        type="text"
                        placeholder={placeholder}
                        value={searchQuery}
                        onChange={(e: any) => {
                            justSelectedRef.current = false
                            setSearchQuery(e.target.value)
                            setIsFocused(true)
                            if (!open && e.target.value.length >= 1) {
                                setOpen(true)
                            }
                        }}
                        onFocus={() => setIsFocused(true)}
                        onBlur={() => {
                            setIsFocused(false)
                            setOpen(false)
                            if (justSelectedRef.current) {
                                justSelectedRef.current = false
                                return
                            }
                            revertSearchQuery()
                        }}
                        onKeyDown={handleKeyDown}
                        disabled={disabled}
                        className={cn("w-full pr-8", (open && filteredItems.length > 0) && "rounded-b-none")}
                    />
                    <Search className="absolute right-3 top-2.5 h-4 w-4 text-muted-foreground opacity-50" />
                </div>
            </PopoverAnchor>
            <PopoverContent
                className="p-0 border-t-0 rounded-t-none"
                style={{ width: contentWidth }}
                align="start"
                onOpenAutoFocus={(e) => e.preventDefault()}
                onInteractOutside={() => {
                    setIsFocused(false);
                    setOpen(false);
                    revertSearchQuery();
                }}
            >
                <div className="max-h-60 overflow-y-auto w-full p-1 bg-popover text-popover-foreground shadow-md rounded-b-md">
                    {filteredItems.length === 0 ? (
                        <div className="p-4 text-sm text-center text-muted-foreground">
                            {emptyMessage}
                        </div>
                    ) : (
                        <ul className="w-full">
                            {filteredItems.map((item, index) => {
                                const isDisabled = Boolean(isOptionDisabled && isOptionDisabled(item.value));
                                const isHighlighted = index === highlightedIndex && !isDisabled;
                                return (
                                    <li
                                        key={item.value}
                                        ref={(el) => { itemRefs.current[index] = el; }}
                                        onMouseEnter={() => {
                                            if (!isDisabled) setHighlightedIndex(index);
                                        }}
                                        onMouseDown={(e) => {
                                            // prevent default to keep input focus if desired, or just let click happen
                                            e.preventDefault();
                                            if (isDisabled) return;
                                            handleSelect(item);
                                        }}
                                        className={cn(
                                            "relative flex cursor-pointer select-none items-center rounded-sm px-2 py-1.5 text-sm outline-none",
                                            isHighlighted ? "bg-accent text-accent-foreground" : "hover:bg-accent hover:text-accent-foreground",
                                            isDisabled && "opacity-50 cursor-not-allowed"
                                        )}
                                    >
                                        <Check
                                            className={cn(
                                                "mr-2 h-4 w-4",
                                                value === item.value ? "opacity-100" : "opacity-0"
                                            )}
                                        />
                                        <div className="flex flex-col">
                                            <span className="font-medium text-foreground">{item.label}</span>
                                            {item.subLabel && <span className="text-xs text-muted-foreground">{item.subLabel}</span>}
                                            {item.tertiaryLabel && <span className="text-xs text-muted-foreground">{item.tertiaryLabel}</span>}
                                        </div>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </div>
            </PopoverContent>
        </Popover>
    )
})
Autocomplete.displayName = "Autocomplete"
