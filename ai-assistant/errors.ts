import { CreateError, ForbiddenError, UserFacingError } from 'hydrooj';

export const AiDisabledError = CreateError(
    'AiDisabledError',
    ForbiddenError,
    'AI assistant is not enabled by administrator.',
);

export const AiContestNotEndedError = CreateError(
    'AiContestNotEndedError',
    ForbiddenError,
    '比赛尚未结束，比赛结束后才能使用 AI 错题分析。',
);

export const AiInsufficientQuotaError = CreateError(
    'AiInsufficientQuotaError',
    ForbiddenError,
    'AI 错题分析使用次数不足，请先前往硬币商城购买使用次数。',
);

export const AiNotConfiguredError = CreateError(
    'AiNotConfiguredError',
    UserFacingError,
    'AI assistant is not configured. Please ask administrator to set endpoint and model.',
    400,
);

export const AiNetworkError = CreateError(
    'AiNetworkError',
    UserFacingError,
    function (this: any) {
        return `Failed to reach AI service: ${this.params[0]}`;
    },
    502,
);

export const AiTimeoutError = CreateError(
    'AiTimeoutError',
    UserFacingError,
    function (this: any) {
        return `AI service request timed out after ${this.params[0]} ms.`;
    },
    504,
);

export const AiUpstreamError = CreateError(
    'AiUpstreamError',
    UserFacingError,
    function (this: any) {
        const detail = this.params[1] ? `: ${this.params[1]}` : '';
        return `AI service request failed with HTTP ${this.params[0]}${detail}`;
    },
    502,
);

export const AiInvalidResponseError = CreateError(
    'AiInvalidResponseError',
    UserFacingError,
    function (this: any) {
        return `AI returned an invalid response: ${this.params[0]}`;
    },
    502,
);
