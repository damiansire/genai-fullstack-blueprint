import {
  Component,
  signal,
  computed,
  inject,
  ChangeDetectionStrategy,
  OnDestroy,
} from '@angular/core';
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
export class DocumentChat implements OnDestroy {
  private readonly apiConfig = inject(API_CONFIG);
  readonly aiStream = inject(AiStreamService);

  icons = { doc: '📄', upload: '📤', send: '🚀', spark: '✨' };

  // UI State
  activeSessionId = signal<string | null>(null);
  /** Only its name is shown: the file is never read or sent. */
  selectedDocument = signal<File | null>(null);

  // Chat State
  prompt = signal('');
  /** Sending clears the field, so Retry reads the question from here. */
  private lastQuestion = '';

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

    this.ask(this.prompt());
    this.prompt.set('');
  }

  /** Sends the same question again, and leaves alone what is typed in the field. */
  onRetry(): void {
    if (this.lastQuestion) this.ask(this.lastQuestion);
  }

  private ask(question: string): void {
    this.lastQuestion = question;
    this.aiStream.startStream('google-text-bison', {
      // The question as it is: a mention of a document would make the model invent one.
      prompt: question,
      maxTokens: 512,
      stream: true,
    });
  }

  // Response computed from stream
  readonly activeResponse = computed(() => this.aiStream.streamAsResponse() ?? null);
  readonly isLoading = computed(() => this.aiStream.isStreaming());
  readonly activeError = computed(() => this.aiStream.streamError());

  ngOnDestroy(): void {
    // The stream state is shared by every page: cancel what is still open, and
    // clear the rest so this answer or error does not show up on the next page.
    this.aiStream.resetStream();
  }
}
