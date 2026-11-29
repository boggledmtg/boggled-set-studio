import { hotkeysCoreFeature, syncDataLoaderFeature } from "@headless-tree/core";
import { useTree } from "@headless-tree/react";
import { useEffect, useRef, useState } from "react";
import type { ImportDirectory, ImportEntry } from "./api";

export function ImportPicker({ browse, open, close }: {
  browse: (path: string | undefined, signal: AbortSignal) => Promise<ImportDirectory>;
  open: (path: string) => void;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [directory, setDirectory] = useState<ImportDirectory>();
  const [path, setPath] = useState("");
  const [request, setRequest] = useState<{ path?: string }>({});
  const [error, setError] = useState("");
  const pathEdit = useRef(0);
  const editPath = (path: string) => {
    ++pathEdit.current;
    setPath(path);
  };

  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const edit = pathEdit.current;
    void browse(request.path, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setDirectory(result);
      if (edit === pathEdit.current) setPath(result.path);
      setError("");
    }).catch((error: Error) => {
      if (!controller.signal.aborted) setError(error.message);
    });
    return () => controller.abort();
  }, [browse, request]);

  const go = (path: string) => setRequest({ path });
  return (
    <dialog ref={dialog} className="import-picker" aria-labelledby="import-title"
      onCancel={(event) => { event.preventDefault(); close(); }}>
      <form className="dialog" onSubmit={(event) => {
        event.preventDefault();
        if (path.trim()) open(path.trim());
      }}>
        <h2 id="import-title">Import set</h2>
        <div className="import-locations">
          <button type="button" disabled={!directory?.parent}
            onClick={() => { if (directory?.parent) go(directory.parent); }}>Up</button>
          {directory?.locations.map(({ name, path }) =>
            <button type="button" key={path + name} onClick={() => go(path)}>{name}</button>)}
        </div>
        <div className="path-row">
          <input aria-label="File or folder path" value={path} autoComplete="off"
            onChange={(event) => editPath(event.target.value)} autoFocus />
          <button type="button" disabled={!path.trim()} onClick={() => go(path.trim())}>Go to folder</button>
        </div>
        {error && <p role="alert">{error}</p>}
        {directory && <ImportEntries directory={directory} selected={path} select={editPath} go={go} open={open} />}
        <div className="dialog-actions">
          <button type="button" onClick={close}>Cancel</button>
          <button type="submit" disabled={!path.trim()}>Open</button>
        </div>
      </form>
    </dialog>
  );
}

function ImportEntries({ directory, selected, select, go, open }: {
  directory: ImportDirectory;
  selected: string;
  select: (path: string) => void;
  go: (path: string) => void;
  open: (path: string) => void;
}) {
  const items = new Map(directory.entries.map((entry) => [entry.path, entry]));
  const tree = useTree<ImportEntry>({
    rootItemId: "directory",
    getItemName: (item) => item.getItemData().name,
    isItemFolder: () => false,
    dataLoader: {
      getItem: (id) => items.get(id) ?? { name: directory.path, path: directory.path, directory: true },
      getChildren: () => directory.entries.map(({ path }) => path),
    },
    features: [syncDataLoaderFeature, hotkeysCoreFeature],
  });
  useEffect(() => tree.rebuildTree(), [directory, tree]);

  return <div className="import-entries" {...tree.getContainerProps("Files and folders")}>
    {tree.getItems().map((item) => {
      const { path, name, directory } = item.getItemData();
      const props = item.getProps();
      return <div key={item.getId()} {...props} aria-selected={selected === path}
        onFocus={(event) => {
          props.onFocus?.(event);
          select(path);
        }}
        onClick={(event) => {
          item.setFocused();
          event.currentTarget.focus();
          select(path);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            open(path);
          } else if (directory && event.key === "ArrowRight") {
            event.preventDefault();
            event.stopPropagation();
            go(path);
          } else {
            props.onKeyDown?.(event);
          }
        }}
        onDoubleClick={() => directory ? go(path) : open(path)}>
        <span aria-hidden="true">{directory ? "▸" : ""}</span>{name}
      </div>;
    })}
  </div>;
}

export function ImportError({ message, close }: { message: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="import-picker" role="alertdialog" aria-labelledby="import-error-title"
    onCancel={(event) => { event.preventDefault(); close(); }}>
    <div className="dialog">
      <h2 id="import-error-title">Import failed</h2>
      <p>{message}</p>
      <div className="dialog-actions"><button type="button" onClick={close} autoFocus>OK</button></div>
    </div>
  </dialog>;
}
