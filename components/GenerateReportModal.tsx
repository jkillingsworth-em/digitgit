
import React, { useState, useMemo } from 'react';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { InventoryItem } from '../types';
import { XMarkIcon } from './icons/XMarkIcon';

interface GenerateReportModalProps {
    onClose: () => void;
    onGenerate: (options: { type: 'all' | 'category' | 'selected' | 'low-alert', value?: string }) => void;
    items: InventoryItem[];
    selectedItemCount: number;
    lowAlertItemCount: number;
}

const GenerateReportModal: React.FC<GenerateReportModalProps> = ({ onClose, onGenerate, items, selectedItemCount, lowAlertItemCount }) => {
    const dialogRef = useDialogFocus(true, onClose);
    const [reportType, setReportType] = useState<'all' | 'category' | 'selected' | 'low-alert'>('all');
    const [selectedCategory, setSelectedCategory] = useState('');

    const categories = useMemo(() => {
        const cats = new Set(items.map(item => item.category || 'Uncategorized'));
        return Array.from(cats).sort();
    }, [items]);

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (reportType === 'category' && !selectedCategory) {
            alert('Please select a category.');
            return;
        }
        onGenerate({ type: reportType, value: reportType === 'category' ? selectedCategory : undefined });
    };

    return (
        <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="Generate report" className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[65] p-4">
            <div className="modal-container max-w-lg">
                <form onSubmit={handleSubmit}>
                    <div className="modal-header">
                        <h2>Generate Report</h2>
                        <button type="button" onClick={onClose} aria-label="Close" className="bg-em-red text-white p-1 rounded-md hover:bg-red-700 transition-colors shadow-sm">
                            <XMarkIcon className="w-6 h-6" />
                        </button>
                    </div>

                    <div className="modal-body">
                        <div className="space-y-4">
                            <p className="text-sm text-neutral-600">Select the data you want to include in the report. The report will contain detailed stock information for the selected items.</p>

                            <fieldset className="space-y-2">
                                <legend className="text-base font-medium text-neutral-900">Report Type</legend>
                                <div className="flex items-center">
                                    <input id="report-all" name="reportType" type="radio" value="all" checked={reportType === 'all'} onChange={() => setReportType('all')} className="h-4 w-4 text-em-red focus:ring-em-red border-neutral-300" />
                                    <label htmlFor="report-all" className="ml-3">All Inventory</label>
                                </div>
                                <div className="flex items-center">
                                    <input id="report-low-alert" name="reportType" type="radio" value="low-alert" checked={reportType === 'low-alert'} onChange={() => setReportType('low-alert')} disabled={lowAlertItemCount === 0} className="h-4 w-4 text-em-red focus:ring-em-red border-neutral-300 disabled:bg-neutral-200" />
                                    <label htmlFor="report-low-alert" className={`ml-3 ${lowAlertItemCount === 0 ? 'text-neutral-700' : ''}`}>
                                        Low Alert Items ({lowAlertItemCount})
                                    </label>
                                </div>
                                <div className="flex items-center">
                                    <input id="report-category" name="reportType" type="radio" value="category" checked={reportType === 'category'} onChange={() => setReportType('category')} className="h-4 w-4 text-em-red focus:ring-em-red border-neutral-300" />
                                    <label htmlFor="report-category" className="ml-3">By Category</label>
                                </div>
                                <div className="flex items-center">
                                    <input id="report-selected" name="reportType" type="radio" value="selected" checked={reportType === 'selected'} onChange={() => setReportType('selected')} disabled={selectedItemCount === 0} className="h-4 w-4 text-em-red focus:ring-em-red border-neutral-300 disabled:bg-neutral-200" />
                                    <label htmlFor="report-selected" className={`ml-3 ${selectedItemCount === 0 ? 'text-neutral-700' : ''}`}>
                                        Selected Items ({selectedItemCount})
                                    </label>
                                </div>
                            </fieldset>

                            {reportType === 'category' && (
                                <div>
                                    <label htmlFor="category-select">Category</label>
                                    <select id="category-select" value={selectedCategory} onChange={e => setSelectedCategory(e.target.value)} className="form-control mt-1">
                                        <option value="" disabled>Select a category...</option>
                                        {categories.map(cat => <option key={cat} value={cat}>{cat}</option>)}
                                    </select>
                                </div>
                            )}

                        </div>
                    </div>
                    <div className="modal-footer">
                        <button type="button" onClick={onClose} className="px-4 py-2 text-sm font-medium text-black bg-white border border-neutral-300 rounded-md shadow-sm hover:bg-neutral-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-neutral-500">
                            Cancel
                        </button>
                        <button type="submit" className="px-4 py-2 text-sm font-medium text-white bg-em-red border border-transparent rounded-md shadow-sm hover:bg-red-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-em-red">
                            Generate
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};

export default GenerateReportModal;
