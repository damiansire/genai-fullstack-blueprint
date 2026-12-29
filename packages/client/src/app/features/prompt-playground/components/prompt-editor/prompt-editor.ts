import { Component, input, output, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { type FieldTree, FormField } from '@angular/forms/signals';

@Component({
  selector: 'app-prompt-editor',
  imports: [CommonModule, FormField],
  templateUrl: './prompt-editor.html',
  styleUrl: './prompt-editor.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PromptEditorComponent {
  prompt = input.required<{ name: string }>();
  promptForm = input.required<FieldTree<{ content: string; description: string }>>();
  isSaving = input.required<boolean>();
  saveSuccess = input.required<boolean>();
  saveError = input<string | null>(null);

  onSubmit = output<void>();

  readonly icons = {
    save: '💾',
    check: '✅',
    warning: '⚠️',
  };
}
