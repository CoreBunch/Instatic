import type { ExperimentalEditorState } from '@core/plugin-sdk'

/** The fields `ExperimentalEditorState` names, which the editor store must really have. */
type TypedEditorStateFields = Pick<ExperimentalEditorState, 'selectedNodeId' | 'selectedNodeIds' | 'activePageId'>

/**
 * The editor store (or a draft of it) as a plugin is told about it. The same
 * object, retyped: plugins get the SDK's `ExperimentalEditorState`, not the
 * internal `EditorStore`, so the store's types stay out of the published
 * package. Passing the store here is what checks that the typed fields still
 * exist on it with the promised types.
 */
export function toPluginEditorState(store: TypedEditorStateFields): ExperimentalEditorState {
  return store as ExperimentalEditorState
}
