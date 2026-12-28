export interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
}

let pending = $state<
  (ConfirmRequest & { settle: (confirmed: boolean) => void }) | undefined
>(undefined);

export const confirmState = {
  get pending() {
    return pending;
  },
};

export function confirmAction(request: ConfirmRequest): Promise<boolean> {
  pending?.settle(false);
  return new Promise((resolve) => {
    pending = {
      ...request,
      settle(confirmed) {
        pending = undefined;
        resolve(confirmed);
      },
    };
  });
}
