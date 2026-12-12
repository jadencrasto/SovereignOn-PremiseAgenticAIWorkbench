"""
backend/api/tasks.py
---------------------
Phase 6: Tasks API router — task management, approvals, and task history.

Endpoints:
    GET    /api/tasks                     — list tasks
    GET    /api/tasks/{task_id}           — get task detail
    POST   /api/tasks/{task_id}/approve   — approve/reject pending step
    POST   /api/tasks/{task_id}/cancel    — cancel a task
    GET    /api/tasks/{task_id}/approvals — list approval history

Task history and cancellation are owner-scoped, including for administrators.
Historical content remains withheld independently of metadata availability.
"""

from __future__ import annotations

import json
import logging
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request, Query
from fastapi.responses import StreamingResponse

from backend.schemas.tasks import (
    TaskSchema,
    TaskSummarySchema,
    TaskListResponse,
    ApprovalSchema,
    ApprovalActionRequest,
    ApprovalListResponse,
    TaskActions,
    TaskAction,
    TaskDisclosure,
)
from backend.auth.dependencies import get_current_user, require_permission
from backend.auth.models import Permission, User, has_permission
from backend.security.task_access import TASK_CONTENT_WITHHELD, task_content_revalidation_available

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/tasks", tags=["tasks"])


# ---------------------------------------------------------------------------
# Dependency helpers
# ---------------------------------------------------------------------------

def get_task_manager(request: Request):
    return request.app.state.task_manager


def get_approval_manager(request: Request):
    return request.app.state.approval_manager


def get_engine(request: Request):
    return request.app.state.engine


# ---------------------------------------------------------------------------
# Authorization helpers
# ---------------------------------------------------------------------------

def _is_task_accessible(task, current_user: User, is_cancel: bool = False) -> bool:
    """
    Check if a task is accessible by the current user:
    - Administrators (UserRole.ADMIN) can access and cancel all tasks.
    - Regular users and operators can only access tasks matching their stable user id.
    - Legacy tasks with user_id=NULL return 404 for read access by non-administrators.
    """
    from backend.auth.models import UserRole
    is_admin = current_user.role == UserRole.ADMIN.value or current_user.role == UserRole.ADMIN
    if is_admin:
        return True

    if not task.user_id:
        return False

    return task.user_id == getattr(current_user, "id", None)


# Task records currently contain no verifiable source-dependency lineage. A
# creation-time clearance is not proof after reclassification or deletion.
# Do not introduce role/admin or legacy-record exceptions for content.
_WITHHELD = TASK_CONTENT_WITHHELD


def _metadata(task, user):
    from backend.agent.task import TERMINAL_TASK_STATUSES, TaskStatus

    if not has_permission(user.role, Permission.MANAGE_TASKS):
        reason = 'permission_denied'
    elif task.status in TERMINAL_TASK_STATUSES:
        reason = 'terminal_state'
    elif task.status in {TaskStatus.PENDING, TaskStatus.PLANNING, TaskStatus.EXECUTING, TaskStatus.AWAITING_APPROVAL}:
        reason = 'available'
    else:
        reason = 'incompatible_state'
    plan_present = task.plan is not None or task.plan_present
    steps = task.plan.steps if task.plan else []
    progress_available = task.plan is not None or not plan_present
    return dict(
        disclosure=TaskDisclosure(plan='withheld' if plan_present else 'absent',
                                  result='withheld' if task.result is not None else 'absent',
                                  error='withheld' if task.error is not None else 'absent'),
        actions=TaskActions(cancel=TaskAction(available=reason == 'available', reason=reason)),
        step_count=len(steps) if progress_available else None,
        completed_steps=sum(step.status == 'completed' for step in steps) if progress_available else None,
    )


# ---------------------------------------------------------------------------
# GET /api/tasks/monitor — Operational Monitoring (Phase 7)
# ---------------------------------------------------------------------------

@router.get("/monitor", summary="Operational task monitoring metrics (Phase 7)")
async def monitor_tasks(
    request: Request,
    stale_threshold_seconds: int = Query(default=3600, ge=60, le=86400),
    task_manager=Depends(get_task_manager),
    current_user: User = Depends(require_permission(Permission.MANAGE_USERS)),
):
    """
    Return operational aggregation of all agent tasks:
    - Grouped by lifecycle status (including timeout & interrupted)
    - Stale task counts
    - Total task metrics
    """
    summary = task_manager.get_monitoring_summary(stale_threshold_seconds=stale_threshold_seconds)
    for items in summary.get('grouped_tasks', {}).values():
        for item in items:
            item['user_request'] = _WITHHELD
            item['error'] = None
            item['session_id'] = _WITHHELD
    return summary


# ---------------------------------------------------------------------------
# GET /api/tasks — list tasks
# ---------------------------------------------------------------------------

@router.get("", response_model=TaskListResponse, summary="List agent tasks")
async def list_tasks(
    request: Request,
    limit: int = Query(default=50, ge=1, le=200),
    status: Optional[str] = Query(default=None),
    task_manager=Depends(get_task_manager),
    current_user: User = Depends(require_permission(Permission.VIEW_DATA)),
):
    """
    List recent tasks.
    All callers, including administrators, only see their own tasks.
    """
    tasks = task_manager.list_tasks(limit=limit, status=status, user_id=current_user.id)

    summaries = []
    for t in tasks:
        summaries.append(TaskSummarySchema(
            task_id=t.task_id,
            session_id='',
            user_request='',
            status=t.status,
            **_metadata(t, current_user),
            created_at=t.created_at,
            updated_at=t.updated_at,
            completed_at=t.completed_at,
        ))

    return TaskListResponse(tasks=summaries, total=len(summaries))


# ---------------------------------------------------------------------------
# GET /api/tasks/{task_id} — get task detail
# ---------------------------------------------------------------------------

@router.get(
    "/{task_id}",
    response_model=TaskSchema,
    summary="Get owner-scoped task metadata",
)
async def get_task(
    task_id: str,
    task_manager=Depends(get_task_manager),
    current_user: User = Depends(require_permission(Permission.VIEW_DATA)),
):
    """Retrieve safe metadata without disclosing historical task content."""
    task = task_manager.get_task(task_id)
    if task is None or not task.user_id or task.user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Task not found")

    return TaskSchema(
        task_id=task.task_id,
        session_id='',
        user_request='',
        plan=None,
        current_step_idx=task.current_step_idx,
        status=task.status,
        result=None,
        error=None,
        created_at=task.created_at,
        updated_at=task.updated_at,
        completed_at=task.completed_at,
        **_metadata(task, current_user),
    )


# ---------------------------------------------------------------------------
# POST /api/tasks/{task_id}/approve — approve or reject a pending step
# ---------------------------------------------------------------------------

@router.post(
    "/{task_id}/approve",
    summary="Approve or reject a pending step",
)
async def approve_task_step(
    task_id: str,
    body: ApprovalActionRequest,
    request: Request,
    task_manager=Depends(get_task_manager),
    approval_manager=Depends(get_approval_manager),
    engine=Depends(get_engine),
    current_user: User = Depends(require_permission(Permission.APPROVE_TASKS)),
):
    """
    Approve or reject the pending approval for a task.

    The approval must match the exact task/step/tool/arguments that were
    submitted.  If any mismatch is detected, execution is rejected.
    """
    # Verify task exists and is accessible
    task = task_manager.get_task(task_id)
    if task is None or not _is_task_accessible(task, current_user):
        raise HTTPException(
            status_code=404,
            detail=f"Task not found: {task_id}",
        )

    # All existing task payloads lack verifiable lineage. Block both approval
    # and rejection through this execution path before reading pending details
    # or consuming an approval. Cancellation remains a separate operation.
    if not task_content_revalidation_available():
        raise HTTPException(status_code=403, detail=_WITHHELD)

    # Cannot approve tasks that are cancelled or in a terminal state
    from backend.agent.task import TaskStatus, TERMINAL_TASK_STATUSES
    if task.status in TERMINAL_TASK_STATUSES or task.status == TaskStatus.CANCELLED:
        raise HTTPException(
            status_code=400,
            detail=f"Cannot approve task in {task.status.value if hasattr(task.status, 'value') else task.status} state",
        )

    # Find the pending approval
    pending = approval_manager.get_pending_for_task(task_id)
    if pending is None:
        raise HTTPException(
            status_code=404,
            detail=f"No pending approval found for task {task_id}",
        )

    approved = body.action == "approve"

    # Use the engine to resume the task (handles hash verification and RBAC role passing)
    user_id = getattr(current_user, "id", None) or getattr(current_user, "username", None)

    async def _resume_stream():
        async for item in engine.resume_agent_task(
            task_id=task_id,
            approval_id=pending.approval_id,
            approved=approved,
            user_role=current_user.role,
            user_id=user_id,
        ):
            if isinstance(item, str):
                yield f"data: {json.dumps({'type': 'delta', 'content': item})}\n\n"
            elif isinstance(item, dict):
                yield f"data: {json.dumps(item)}\n\n"
            elif isinstance(item, list):
                # Sources sentinel — skip in approval response
                pass

        # Final done event on approval resume stream
        yield f"data: {json.dumps({'type': 'done', 'task_id': task_id})}\n\n"

    return StreamingResponse(
        _resume_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


# ---------------------------------------------------------------------------
# POST /api/tasks/{task_id}/cancel — cancel a task
# ---------------------------------------------------------------------------

@router.post(
    "/{task_id}/cancel",
    summary="Cancel a running or paused task",
)
async def cancel_task(
    task_id: str,
    task_manager=Depends(get_task_manager),
    current_user: User = Depends(require_permission(Permission.MANAGE_TASKS)),
):
    """Cancel a task that is in progress or awaiting approval."""
    from backend.agent.task import TaskStateError

    task = task_manager.get_task(task_id)
    if task is None or not task.user_id or task.user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Task not found")

    try:
        cancelled_task = task_manager.cancel_task(task_id)
        return {
            "task_id": cancelled_task.task_id,
            "status": cancelled_task.status,
            "message": "Task cancelled",
        }
    except TaskStateError:
        raise HTTPException(status_code=400, detail='Task cannot be cancelled in its current state.',
                            headers={'X-Error-Code': 'TASK_CANCEL_FAILED'}) from None


# ---------------------------------------------------------------------------
# GET /api/tasks/{task_id}/approvals — list approval history
# ---------------------------------------------------------------------------

@router.get(
    "/{task_id}/approvals",
    response_model=ApprovalListResponse,
    summary="List approval history for a task",
)
async def list_task_approvals(
    task_id: str,
    task_manager=Depends(get_task_manager),
    approval_manager=Depends(get_approval_manager),
    current_user: User = Depends(require_permission(Permission.VIEW_DATA)),
):
    """List all approval requests (including resolved) for a task."""
    task = task_manager.get_task(task_id)
    if task is None or not _is_task_accessible(task, current_user):
        raise HTTPException(status_code=404, detail=f"Task not found: {task_id}")

    # Approval reasons and bindings can contain derived sensitive data.
    if not task_content_revalidation_available():
        raise HTTPException(status_code=403, detail=_WITHHELD)

    approvals = approval_manager.get_approvals_for_task(task_id)

    schemas = [
        ApprovalSchema(
            approval_id=a.approval_id,
            task_id=a.task_id,
            step_id=a.step_id,
            tool_name=a.tool_name,
            arguments_hash=a.arguments_hash,
            risk_level=a.risk_level,
            reason=a.reason,
            status=a.status,
            created_at=a.created_at,
            expires_at=a.expires_at,
            resolved_at=a.resolved_at,
        )
        for a in approvals
    ]

    return ApprovalListResponse(approvals=schemas, total=len(schemas))
