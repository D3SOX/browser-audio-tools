import { type ComponentType, useEffect, useState } from 'react';
import { Footer } from './components/Footer';
import { OperationPicker } from './components/OperationPicker';
import './styles.css';
import { ConvertTool } from './tools/ConvertTool';
import { CoverTool } from './tools/CoverTool';
import { MergeTool } from './tools/MergeTool';
import { NoiseTool } from './tools/NoiseTool';
import { RetagTool } from './tools/RetagTool';
import { RetagWavTool } from './tools/RetagWavTool';
import { TrimTool } from './tools/TrimTool';
import { VisualizeTool } from './tools/VisualizeTool';
import type { Operation, ToolProps } from './types';

const TOOLS: Record<Operation, ComponentType<ToolProps>> = {
  convert: ConvertTool,
  trim: TrimTool,
  merge: MergeTool,
  retag: RetagTool,
  'retag-wav': RetagWavTool,
  noise: NoiseTool,
  visualize: VisualizeTool,
  cover: CoverTool,
};

const OPERATIONS = Object.keys(TOOLS) as Operation[];

const getOperationFromHash = (): Operation | undefined => {
  const hash = window.location.hash.slice(1);
  return OPERATIONS.find((operation) => operation === hash);
};

export default function App() {
  const [operation, setOperation] = useState<Operation>('convert');
  const [resetCounts, setResetCounts] = useState<
    Partial<Record<Operation, number>>
  >({});

  const changeOperation = (nextOperation: Operation) => {
    setOperation(nextOperation);
    window.history.replaceState(null, '', `#${nextOperation}`);
  };

  useEffect(() => {
    const syncWithHash = () => {
      const hashOperation = getOperationFromHash();
      if (hashOperation) setOperation(hashOperation);
    };
    if (!getOperationFromHash()) {
      window.history.replaceState(null, '', '#convert');
    }
    syncWithHash();
    window.addEventListener('hashchange', syncWithHash);
    return () => window.removeEventListener('hashchange', syncWithHash);
  }, []);

  return (
    <main className="card">
      <OperationPicker operation={operation} onChange={changeOperation} />

      {/* All tools stay mounted, so switching keeps their files and results. */}
      {OPERATIONS.map((toolOperation) => {
        const Tool = TOOLS[toolOperation];
        const resetCount = resetCounts[toolOperation] ?? 0;
        return (
          <div
            key={`${toolOperation}-${resetCount}`}
            hidden={operation !== toolOperation}
          >
            <Tool
              onReset={() =>
                setResetCounts((prev) => ({
                  ...prev,
                  [toolOperation]: resetCount + 1,
                }))
              }
            />
          </div>
        );
      })}

      <Footer />
    </main>
  );
}
