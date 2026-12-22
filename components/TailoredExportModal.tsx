
import React, { useState } from 'react';
import { XMarkIcon } from './icons/XMarkIcon';
import { DocumentChartBarIcon } from './icons/DocumentChartBarIcon';

interface TailoredExportModalProps {
    onClose: () => void;
    onExport: (fields: string[]) => void;
    /** Render as a card on the Import / export page instead of a pop-up. */
    embedded?: boolean;
}

const TailoredExportModal: React.FC<TailoredExportModalProps> = ({ onClose, onExport, embedded = false }) => {
    const [selectedFields, setSelectedFields] = useState<Set<string>>(new Set(['category']));

    const optionalFields = [
        { id: 'category', label: 'Category' },
        { id: 'subCategory', label: 'Sub-category' },
        { id: 'price', label: 'Unit price' },
        { id: 'usage_2025', label: '2025 usage' },
        { id: 'usage_2024', label: '2024 usage' },
        { id: 'usage_2023', label: '2023 usage' },
        { id: 'usage_2022', label: '2022 usage' },
        { id: 'usage_2021', label: '2021 usage' },
    ];

    const toggleField = (id: string) => {
        const next = new Set(selectedFields);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        setSelectedFields(next);
    };

    const card = (
        <div className={embedded ? 'overflow-hidden rounded-lg border border-neutral-200 bg-white' : 'bg-white rounded-2xl shadow-2xl max-w-lg w-full overflow-hidden animate-fade-in-down'}>
            <div className="flex items-center justify-between border-b border-neutral-200 px-6 py-4">
                <h2 className="!mb-0 flex items-center gap-2 text-lg font-bold text-em-ink">
                    <DocumentChartBarIcon className="h-5 w-5 text-em-red" />
                    Export inventory to CSV
                </h2>
                {!embedded && (
                    <button onClick={onClose} aria-label="Close" className="rounded-md p-1 text-neutral-500 hover:bg-neutral-100">
                        <XMarkIcon className="h-6 w-6" />
                    </button>
                )}
            </div>
            <div className="p-6">
                <p className="mb-5 text-[15px] text-neutral-600">
                    One row per part per location. Item code, description, location, source (OH, or PO for stock received on a purchase order), and quantity are always included. Pick any extra columns:
                </p>
                <div className="grid grid-cols-2 gap-2.5">
                    {optionalFields.map(field => {
                        const on = selectedFields.has(field.id);
                        return (
                            <label key={field.id} className={`!mb-0 flex cursor-pointer items-center gap-2.5 rounded-md border px-3 py-2.5 text-sm font-semibold ${on ? 'border-em-red bg-red-50 text-em-ink' : 'border-neutral-200 bg-white text-neutral-700'}`}>
                                <input type="checkbox" checked={on} onChange={() => toggleField(field.id)} className="h-4 w-4 rounded border-neutral-300" />
                                {field.label}
                            </label>
                        );
                    })}
                </div>
            </div>
            <div className="flex justify-end gap-3 border-t border-neutral-200 bg-em-page px-6 py-4">
                {!embedded && <button onClick={onClose} className="h-11 rounded-md border border-neutral-300 bg-white px-4 text-sm font-semibold text-em-ink">Cancel</button>}
                <button onClick={() => onExport(Array.from(selectedFields))} className="h-11 rounded-md bg-em-red px-5 text-sm font-semibold text-white hover:bg-em-red-dark">
                    Download CSV
                </button>
            </div>
        </div>
    );

    if (embedded) return card;
    return <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4">{card}</div>;
};

export default TailoredExportModal;
