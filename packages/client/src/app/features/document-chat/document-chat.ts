import { Component, signal, computed, inject, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { API_CONFIG } from '../../core/tokens/api-config';
import { AiStreamService } from '../../core/services/ai-stream.service';
import { ModelResponse } from '../../shared/components/model-response/model-response';
import { ChatSidebar } from '../../shared/components/chat-sidebar/chat-sidebar';

@Component({
  selector: 'app-document-chat',
  imports: [CommonModule, FormsModule, ModelResponse, ChatSidebar],
  templateUrl: './document-chat.html',
  styleUrl: './document-chat.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DocumentChat {
  private readonly apiConfig = inject(API_CONFIG);
  readonly aiStream = inject(AiStreamService);

  icons = { doc: '📄', upload: '📤', send: '🚀', spark: '✨' };

  // UI State
  activeSessionId = signal<string | null>(null);
  /** Only its name is shown: the file is never read or sent. */
  selectedDocument = signal<File | null>(null);

  // Chat State
  prompt = signal('');

  loadSession(id: string): void {
    this.activeSessionId.set(id);
    this.aiStream.resetStream();
  }

  resetForm(): void {
    this.activeSessionId.set(null);
    this.selectedDocument.set(null);
    this.prompt.set('');
    this.aiStream.resetStream();
  }

  onFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      this.selectedDocument.set(input.files[0]!);
    }
  }

  onSubmit(): void {
    if (!this.prompt().trim()) return;

    this.aiStream.startStream('google-text-bison', {
      // The question as it is: a mention of a document would make the model invent one.
      prompt: this.prompt(),
      maxTokens: 512,
      stream: true,
    });

    this.prompt.set('');
  }

  // Response computed from stream
  readonly activeResponse = computed(() => this.aiStream.streamAsResponse() ?? null);
  // Empty once the stream ends: the live view would stay on screen with its
  // "Live" badge, on top of the finished answer that shows the same text.
  readonly liveText = computed(() =>
    this.aiStream.isStreaming() ? this.aiStream.streamText() : '',
  );
  readonly isLoading = computed(() => this.aiStream.isStreaming());
  readonly activeError = computed(() => this.aiStream.streamError());
}
