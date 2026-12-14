export const assistantErrorMessages = {
  deliverableUploadRejected: 'Storage rejected the upload',
  deliverableUploadUnreachable: 'Upload could not reach storage',
  featureUnavailable: 'This feature is not available on the connected service yet.',
  invalidCliStages:
    'Use 1–8 CLI stages and give each stage an instruction of up to 12,000 characters.',
  requestEnded: 'This user request has ended.',
  sourceNotFoundInHistory:
    'The source could not be located within the available conversation history.',
  serviceUnreachable: 'The service could not be reached.',
  conversationChanged: 'The conversation changed.'
} as const
