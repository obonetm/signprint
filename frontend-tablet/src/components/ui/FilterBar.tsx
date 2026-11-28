import { Search } from 'lucide-react';

export interface FilterConfig {
 id: string;
 value: string;
 onChange: (val: string) => void;
 options: string[];
 allLabel: string;
}

interface FilterBarProps {
 searchTerm: string;
 onSearchChange: (val: string) => void;
 searchPlaceholder?: string;
 filters: FilterConfig[];
}

export function FilterBar({ searchTerm, onSearchChange, searchPlaceholder ="Buscar...", filters }: FilterBarProps) {
 return (
 <div className="bg-white p-4 rounded-xl border border-hairline mb-6 flex flex-col md:flex-row gap-4 items-center">
 <div className="relative flex-1 w-full">
 <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-text-neutral"size={18} />
 <input
 type="text"
 placeholder={searchPlaceholder}
 value={searchTerm}
 onChange={(e) => onSearchChange(e.target.value)}
 className="w-full pl-10 pr-4 py-2 rounded-xl bg-surface-soft border border-hairline text-ink focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all"
 />
 </div>
 
 {filters.length > 0 && (
 <div className="flex gap-4 w-full md:w-auto flex-wrap">
 {filters.map((filter) => (
 <select
 key={filter.id}
 value={filter.value}
 onChange={(e) => filter.onChange(e.target.value)}
 className="bg-surface-soft border border-hairline text-text-primary rounded-xl px-4 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
 >
 <option value="">{filter.allLabel}</option>
 {filter.options.map(opt => (
 <option key={opt} value={opt}>{opt}</option>
 ))}
 </select>
 ))}
 </div>
 )}
 </div>
 );
}
