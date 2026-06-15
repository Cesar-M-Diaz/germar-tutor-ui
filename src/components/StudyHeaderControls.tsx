import { ModelSelector } from './ModelSelector';

interface Props {
  drawerOpen: boolean;
  onToggleDrawer: () => void;
  activeProvider: string;
  activeModel: string;
  onProviderModelChange: (providerId: string, modelId: string) => void;
}

export function StudyHeaderControls({
  drawerOpen,
  onToggleDrawer,
  activeProvider,
  activeModel,
  onProviderModelChange,
}: Props) {
  return (
    <div className="flex gap-2">
      <ModelSelector
        activeProvider={activeProvider}
        activeModel={activeModel}
        onSelect={onProviderModelChange}
      />
      <button
        onClick={onToggleDrawer}
        className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
          drawerOpen
            ? 'bg-indigo-600 text-white'
            : 'bg-zinc-800 text-zinc-200 hover:bg-zinc-700 light:bg-zinc-100 light:text-zinc-800 light:hover:bg-zinc-200'
        }`}
      >
        {drawerOpen ? 'Cerrar asistente' : 'Asistente'}
      </button>
    </div>
  );
}
