import { type ComponentType, useEffect, useState } from 'react';
import { Footer } from './components/Footer';
import { OperationPicker } from './components/OperationPicker';
import { clearSettings } from './hooks/useSettings';
import { OpenedFilesContext, onFilesOpened } from './openedFiles';
import {
  getPageTitle,
  OPERATION_NAMES,
  type Operation,
  SITE_NAME,
} from './operations';
import './styles.css';
import { ConvertTool } from './tools/ConvertTool';
import { CoverTool } from './tools/CoverTool';
import { InfoTool } from './tools/InfoTool';
import { MergeTool } from './tools/MergeTool';
import { NoiseTool } from './tools/NoiseTool';
import { RetagTool } from './tools/RetagTool';
import { SplitTool } from './tools/SplitTool';
import { TrimTool } from './tools/TrimTool';
import { VisualizeTool } from './tools/VisualizeTool';
import type { ToolProps } from './types';

const TOOLS: Record<Operation, ComponentType<ToolProps>> = {
  convert: ConvertTool,
  trim: TrimTool,
  split: SplitTool,
  merge: MergeTool,
  retag: RetagTool,
  noise: NoiseTool,
  visualize: VisualizeTool,
  cover: CoverTool,
  info: InfoTool,
};

const findOperation = (name: string) =>
  OPERATION_NAMES.find((operation) => operation === name);

type AppProps = {
  /** The tool of the page. The home page has none and starts with the first. */
  pageOperation?: Operation;
};

export default function App({ pageOperation }: AppProps) {
  const [operation, setOperation] = useState<Operation>(
    pageOperation ?? 'convert',
  );
  const [resetCounts, setResetCounts] = useState<
    Partial<Record<Operation, number>>
  >({});

  // Every tool gets them when it is first shown, as any of them could be meant.
  const [openedFiles, setOpenedFiles] = useState<
    Partial<Record<Operation, File[]>>
  >({});

  useEffect(() => {
    onFilesOpened((files) =>
      setOpenedFiles(
        Object.fromEntries(OPERATION_NAMES.map((name) => [name, files])),
      ),
    );
  }, []);

  // Every tool has its own page, but switching doesn't load it, so files and
  // results stay.
  const changeOperation = (nextOperation: Operation) => {
    if (nextOperation === operation) return;
    setOperation(nextOperation);
    window.history.pushState(null, '', `/${nextOperation}`);
    document.title = getPageTitle(nextOperation);
  };

  useEffect(() => {
    const syncWithPath = () => {
      const pathOperation = findOperation(window.location.pathname.slice(1));
      setOperation(pathOperation ?? 'convert');
      document.title = pathOperation ? getPageTitle(pathOperation) : SITE_NAME;
    };
    // Tools used to be at "/#trim".
    const hash = window.location.hash.slice(1);
    const hashOperation =
      hash === 'retag-wav' ? 'convert' : findOperation(hash);
    if (hashOperation) {
      window.history.replaceState(null, '', `/${hashOperation}`);
      syncWithPath();
    }
    window.addEventListener('popstate', syncWithPath);
    return () => window.removeEventListener('popstate', syncWithPath);
  }, []);

  return (
    <main className="card">
      <OperationPicker operation={operation} onChange={changeOperation} />

      {/* All tools stay mounted, so switching keeps their files and results. */}
      {OPERATION_NAMES.map((toolOperation) => {
        const Tool = TOOLS[toolOperation];
        const resetCount = resetCounts[toolOperation] ?? 0;
        const files = openedFiles[toolOperation];
        const isOpen = operation === toolOperation;
        return (
          <div key={`${toolOperation}-${resetCount}`} hidden={!isOpen}>
            <OpenedFilesContext
              value={
                isOpen && files
                  ? {
                      files,
                      onTake: () =>
                        setOpenedFiles(
                          ({ [toolOperation]: _, ...rest }) => rest,
                        ),
                    }
                  : null
              }
            >
              <Tool
                onReset={() => {
                  clearSettings(toolOperation);
                  setResetCounts((prev) => ({
                    ...prev,
                    [toolOperation]: resetCount + 1,
                  }));
                }}
              />
            </OpenedFilesContext>
          </div>
        );
      })}

      <Footer />
    </main>
  );
}
