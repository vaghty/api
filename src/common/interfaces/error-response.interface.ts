export interface ErrorResponse {
  error: {
    code: string;
    message: string;
    /** Per-field translated validation messages — present only for VALIDATION_ERROR. */
    details?: string[];
  };
}
