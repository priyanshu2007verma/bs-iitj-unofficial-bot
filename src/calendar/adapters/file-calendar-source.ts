import fs from 'node:fs/promises';
import path from 'node:path';
import type { CalendarSourceAdapter } from '../types.js';

export class FileCalendarSourceAdapter implements CalendarSourceAdapter {
  constructor(
    private readonly filePathOrBuffer: string | Buffer,
    private readonly identifier: string = 'local_file',
  ) {}

  static fromBuffer(buffer: Buffer, identifier: string = 'buffer.ics'): FileCalendarSourceAdapter {
    return new FileCalendarSourceAdapter(buffer, identifier);
  }

  static fromPath(filePath: string): FileCalendarSourceAdapter {
    return new FileCalendarSourceAdapter(filePath);
  }

  async getCalendarContent(): Promise<string> {
    if (Buffer.isBuffer(this.filePathOrBuffer)) {
      return this.filePathOrBuffer.toString('utf-8');
    }

    const resolved = path.resolve(this.filePathOrBuffer);
    return await fs.readFile(resolved, 'utf-8');
  }

  getSourceIdentifier(): string {
    if (Buffer.isBuffer(this.filePathOrBuffer)) {
      return this.identifier;
    }
    return path.basename(this.filePathOrBuffer);
  }

  getSourceType(): 'file' | 'url' {
    return 'file';
  }
}
