'use client'

import { useState } from 'react'
import { File, Trash2, Plus } from 'lucide-react'
import clsx from 'clsx'

interface FileTreeProps {
  files: Record<string, string>
  currentFile: string
  onFileSelect: (fileName: string) => void
  onFileCreate: (fileName: string) => void
  onFileDelete: (fileName: string) => void
}

export default function FileTree({
  files,
  currentFile,
  onFileSelect,
  onFileCreate,
  onFileDelete,
}: FileTreeProps) {
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set(['root']))
  const [showNewFileInput, setShowNewFileInput] = useState(false)
  const [newFileName, setNewFileName] = useState('')

  const handleCreateFile = () => {
    if (newFileName.trim()) {
      onFileCreate(newFileName.trim())
      setNewFileName('')
      setShowNewFileInput(false)
    }
  }

  const handleDeleteFile = (e: React.MouseEvent<HTMLButtonElement>, fileName: string) => {
    e.stopPropagation()
    if (confirm(`Delete ${fileName}?`)) {
      onFileDelete(fileName)
    }
  }

  const fileList = Object.keys(files).sort()

  return (
    <div className="flex-1 overflow-y-auto p-2">
      <div className="flex items-center justify-between mb-2 px-1">
        <span className="text-xs font-semibold text-[#858585] uppercase tracking-wider">Explorer</span>
        <button
          onClick={() => setShowNewFileInput(true)}
          className="p-1 hover:bg-[#2a2d2e] rounded text-[#858585] hover:text-white transition-colors"
          title="New File"
        >
          <Plus size={14} />
        </button>
      </div>

      {showNewFileInput && (
        <div className="mb-2 flex gap-1 px-1">
          <input
            type="text"
            value={newFileName}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewFileName(e.target.value)}
            onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
              if (e.key === 'Enter') handleCreateFile()
              if (e.key === 'Escape') {
                setShowNewFileInput(false)
                setNewFileName('')
              }
            }}
            placeholder="filename.ext"
            className="flex-1 px-2 py-1 text-sm bg-[#1e1e1e] border border-[#3e3e42] rounded text-white focus:outline-none focus:border-[#0e639c]"
            autoFocus
          />
          <button
            onClick={handleCreateFile}
            className="px-2 py-1 text-sm bg-[#0e639c] hover:bg-[#1177bb] text-white rounded transition-colors"
          >
            Create
          </button>
        </div>
      )}

      <div className="space-y-0.5">
        {fileList.map((fileName) => (
          <div
            key={fileName}
            className={clsx(
              'flex items-center gap-2 px-2 py-1.5 rounded cursor-pointer group transition-colors',
              currentFile === fileName
                ? 'bg-[#094771] text-white'
                : 'hover:bg-[#2a2d2e] text-[#cccccc]'
            )}
            onClick={() => onFileSelect(fileName)}
          >
            <File size={14} className="flex-shrink-0 text-[#858585]" />
            <span className="flex-1 text-sm truncate">{fileName}</span>
            <button
              onClick={(e) => handleDeleteFile(e, fileName)}
              className="opacity-0 group-hover:opacity-100 p-1 hover:bg-[#3e3e42] rounded text-[#858585] hover:text-white transition-all"
              title="Delete"
            >
              <Trash2 size={12} />
            </button>
          </div>
        ))}
      </div>

      {fileList.length === 0 && (
        <div className="text-center py-8 text-[#858585] text-sm">
          <p>No files yet</p>
          <p className="text-xs mt-1">Click + to create a file</p>
        </div>
      )}
    </div>
  )
}

