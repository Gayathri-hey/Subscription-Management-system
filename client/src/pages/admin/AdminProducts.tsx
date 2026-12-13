import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Package, Plus, Search, Archive, Trash2, Edit, Eye,
  ChevronDown, RefreshCw, AlertCircle, LayoutGrid, Table as TableIcon,
} from 'lucide-react';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ConfirmationDialog } from '@/components/shared/ConfirmationDialog';
import { EmptyState } from '@/components/shared/EmptyState';
import { LoadingSkeleton, TableSkeleton } from '@/components/shared/LoadingSkeleton';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { productsApi, type Product } from '@/services/products.api';
import { formatCurrency, formatDate } from '@/lib/utils';

const PRODUCT_TYPES = ['Service', 'Software', 'Hardware', 'Subscription', 'Addon', 'License', 'Support', 'Other'];

export const AdminProducts: React.FC = () => {
  const navigate = useNavigate();

  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'table' | 'grid'>('table');

  // Pagination
  const [page, setPage] = useState(1);
  const [limit] = useState(10);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);

  // Filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');

  // Confirmation dialog
  const [confirmDialog, setConfirmDialog] = useState<{
    open: boolean;
    type: 'archive' | 'delete';
    product?: Product;
  }>({ open: false, type: 'archive' });
  const [actionLoading, setActionLoading] = useState(false);

  const fetchProducts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const resp = await productsApi.list({
        page,
        limit,
        search: search || undefined,
        status: statusFilter || undefined,
        type: typeFilter || undefined,
        category: categoryFilter || undefined,
        sortBy: 'createdAt',
        sortOrder: 'desc',
      });
      setProducts((resp.data as any) || []);
      setTotalPages((resp as any).meta?.totalPages ?? 1);
      setTotal((resp as any).meta?.total ?? 0);
    } catch (e: any) {
      setError(e?.message || 'Failed to load products');
    } finally {
      setLoading(false);
    }
  }, [page, limit, search, statusFilter, typeFilter, categoryFilter]);

  useEffect(() => {
    const timer = setTimeout(fetchProducts, 250);
    return () => clearTimeout(timer);
  }, [fetchProducts]);

  const handleArchive = async () => {
    if (!confirmDialog.product) return;
    setActionLoading(true);
    try {
      await productsApi.archive(confirmDialog.product._id);
      setConfirmDialog({ open: false, type: 'archive' });
      fetchProducts();
    } catch (e: any) {
      setError(e?.message || 'Archive failed');
    } finally {
      setActionLoading(false);
    }
  };

  const handleDelete = async () => {
    if (!confirmDialog.product) return;
    setActionLoading(true);
    try {
      await productsApi.delete(confirmDialog.product._id);
      setConfirmDialog({ open: false, type: 'delete' });
      fetchProducts();
    } catch (e: any) {
      setError(e?.message || 'Delete failed');
    } finally {
      setActionLoading(false);
    }
  };

  const resetFilters = () => {
    setSearch('');
    setStatusFilter('');
    setTypeFilter('');
    setCategoryFilter('');
    setPage(1);
  };

  const hasFilters = Boolean(search || statusFilter || typeFilter || categoryFilter);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-foreground">
            Product Catalog
          </h2>
          <p className="text-sm text-muted-foreground">
            Manage products, variants, and pricing for subscriptions.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center rounded-lg border border-border bg-card p-0.5">
            <Button
              type="button"
              variant={viewMode === 'table' ? 'secondary' : 'ghost'}
              size="sm"
              className="h-7 px-2.5"
              onClick={() => setViewMode('table')}
              aria-label="Table view"
            >
              <TableIcon className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant={viewMode === 'grid' ? 'secondary' : 'ghost'}
              size="sm"
              className="h-7 px-2.5"
              onClick={() => setViewMode('grid')}
              aria-label="Grid view"
            >
              <LayoutGrid className="h-4 w-4" />
            </Button>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={fetchProducts}
            className="hidden sm:flex"
            aria-label="Refresh products"
          >
            <RefreshCw className="h-4 w-4" />
          </Button>
          <Button
            id="add-product-btn"
            onClick={() => navigate('/admin/products/new')}
          >
            <Plus className="h-4 w-4 mr-2" />
            Add Product
          </Button>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {[
          { label: 'Matching Products', value: total, color: 'text-primary' },
          {
            label: 'Active (Page)',
            value: products.filter((p) => p.status === 'active').length,
            color: 'text-emerald-400',
          },
          {
            label: 'Draft (Page)',
            value: products.filter((p) => p.status === 'draft').length,
            color: 'text-amber-400',
          },
          {
            label: 'Archived (Page)',
            value: products.filter((p) => p.status === 'archived').length,
            color: 'text-slate-400',
          },
        ].map((stat) => (
          <Card key={stat.label} className="p-4">
            <div className={`text-2xl font-bold font-mono ${stat.color}`}>{stat.value}</div>
            <div className="text-xs text-muted-foreground mt-1">{stat.label}</div>
          </Card>
        ))}
      </div>

      {/* Filters + Content */}
      <Card>
        <CardHeader className="pb-4">
          <div className="flex flex-col lg:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                id="product-search"
                placeholder="Search products, codes, categories..."
                value={search}
                onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                className="pl-9"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Input
                id="category-filter"
                placeholder="Filter category..."
                value={categoryFilter}
                onChange={(e) => { setCategoryFilter(e.target.value); setPage(1); }}
                className="w-[160px]"
              />
              <Select value={typeFilter || 'all'} onValueChange={(v) => { setTypeFilter(v === 'all' ? '' : v); setPage(1); }}>
                <SelectTrigger className="w-[140px]" id="type-filter">
                  <SelectValue placeholder="Type" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Types</SelectItem>
                  {PRODUCT_TYPES.map((t) => (
                    <SelectItem key={t} value={t}>{t}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={statusFilter || 'all'} onValueChange={(v) => { setStatusFilter(v === 'all' ? '' : v); setPage(1); }}>
                <SelectTrigger className="w-[140px]" id="status-filter">
                  <SelectValue placeholder="Status" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Statuses</SelectItem>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="draft">Draft</SelectItem>
                  <SelectItem value="archived">Archived</SelectItem>
                </SelectContent>
              </Select>
              {hasFilters && (
                <Button variant="ghost" size="sm" onClick={resetFilters}>
                  Clear Filters
                </Button>
              )}
            </div>
          </div>
        </CardHeader>

        <CardContent className="pt-0">
          {error && (
            <div className="flex items-center gap-2 p-4 rounded-lg bg-destructive/10 text-destructive text-sm mb-4">
              <AlertCircle className="h-4 w-4 shrink-0" />
              {error}
            </div>
          )}

          {loading && (
            viewMode === 'table' ? (
              <TableSkeleton rows={6} columns={7} />
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {Array.from({ length: 6 }).map((_, i) => (
                  <LoadingSkeleton key={i} variant="card" className="h-48" />
                ))}
              </div>
            )
          )}

          {!loading && products.length === 0 && (
            <EmptyState
              icon={<Package className="h-12 w-12" />}
              title="No products found"
              description={hasFilters ? 'Try adjusting your search or filter criteria.' : 'Create your first product to get started.'}
              action={
                !hasFilters ? (
                  <Button onClick={() => navigate('/admin/products/new')}>
                    <Plus className="h-4 w-4 mr-2" />
                    Add Product
                  </Button>
                ) : (
                  <Button variant="outline" onClick={resetFilters}>Clear Filters</Button>
                )
              }
            />
          )}

          {/* Table View */}
          {!loading && products.length > 0 && viewMode === 'table' && (
            <div className="rounded-xl border border-border/60 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-border/60 bg-muted/30 text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                    <tr>
                      <th className="px-4 py-3.5">Product</th>
                      <th className="px-4 py-3.5">Type</th>
                      <th className="px-4 py-3.5">Category</th>
                      <th className="px-4 py-3.5 text-right">Sales Price</th>
                      <th className="px-4 py-3.5 text-right">Cost Price</th>
                      <th className="px-4 py-3.5 text-center">Variants</th>
                      <th className="px-4 py-3.5">Status</th>
                      <th className="px-4 py-3.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/50">
                    {products.map((product) => (
                      <tr
                        key={product._id}
                        className="hover:bg-muted/20 transition-colors cursor-pointer"
                        onClick={() => navigate(`/admin/products/${product._id}`)}
                      >
                        <td className="px-4 py-3.5">
                          <div className="flex items-center gap-3">
                            <div className="h-9 w-9 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                              <Package className="h-4 w-4" />
                            </div>
                            <div className="min-w-0">
                              <div className="font-semibold text-foreground truncate">{product.name}</div>
                              <div className="text-xs font-mono text-muted-foreground">{product.code}</div>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3.5 text-foreground">{product.type || '—'}</td>
                        <td className="px-4 py-3.5">
                          <span className="px-2 py-0.5 rounded bg-secondary text-secondary-foreground text-xs font-medium">
                            {product.category}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono font-semibold text-foreground">
                          {formatCurrency(parseFloat(String(product.salesPrice)) || 0)}
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono text-muted-foreground">
                          {product.costPrice !== undefined && product.costPrice !== null
                            ? formatCurrency(parseFloat(String(product.costPrice)) || 0)
                            : '—'}
                        </td>
                        <td className="px-4 py-3.5 text-center font-mono text-muted-foreground">
                          {product.variantsCount ?? 0}
                        </td>
                        <td className="px-4 py-3.5">
                          <StatusBadge status={product.status} size="sm" />
                        </td>
                        <td className="px-4 py-3.5 text-right" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              title="Edit product"
                              onClick={() => navigate(`/admin/products/${product._id}`)}
                            >
                              <Edit className="h-4 w-4" />
                            </Button>
                            {product.status !== 'archived' && (
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 text-amber-400 hover:text-amber-300"
                                title="Archive product"
                                onClick={() => setConfirmDialog({ open: true, type: 'archive', product })}
                              >
                                <Archive className="h-4 w-4" />
                              </Button>
                            )}
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-muted-foreground hover:text-destructive"
                              title="Delete product"
                              onClick={() => setConfirmDialog({ open: true, type: 'delete', product })}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Grid View */}
          {!loading && products.length > 0 && viewMode === 'grid' && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {products.map((product) => (
                <ProductCard
                  key={product._id}
                  product={product}
                  onEdit={() => navigate(`/admin/products/${product._id}`)}
                  onView={() => navigate(`/admin/products/${product._id}`)}
                  onArchive={() => setConfirmDialog({ open: true, type: 'archive', product })}
                  onDelete={() => setConfirmDialog({ open: true, type: 'delete', product })}
                />
              ))}
            </div>
          )}

          {/* Pagination */}
          {!loading && total > 0 && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mt-6 pt-4 border-t border-border">
              <span className="text-sm text-muted-foreground">
                Showing page <strong className="text-foreground">{page}</strong> of{' '}
                <strong className="text-foreground">{totalPages}</strong> ({total} total)
              </span>
              <div className="flex gap-2">
                <Button
                  variant="outline" size="sm"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => p - 1)}
                >
                  Previous
                </Button>
                <Button
                  variant="outline" size="sm"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Confirmation Dialogs */}
      <ConfirmationDialog
        open={confirmDialog.open && confirmDialog.type === 'archive'}
        onOpenChange={(open) => setConfirmDialog((d) => ({ ...d, open }))}
        title="Archive Product"
        description={`Are you sure you want to archive "${confirmDialog.product?.name}"? It will no longer be available for new subscriptions.`}
        confirmLabel="Archive"
        onConfirm={handleArchive}
        isLoading={actionLoading}
        variant="warning"
      />
      <ConfirmationDialog
        open={confirmDialog.open && confirmDialog.type === 'delete'}
        onOpenChange={(open) => setConfirmDialog((d) => ({ ...d, open }))}
        title="Delete Product"
        description={`Are you sure you want to permanently delete "${confirmDialog.product?.name}"? This action cannot be undone.`}
        confirmLabel="Delete"
        onConfirm={handleDelete}
        isLoading={actionLoading}
        variant="danger"
      />
    </div>
  );
};

// ─── Product Card Component ────────────────────────────────────────────────────

interface ProductCardProps {
  product: Product;
  onEdit: () => void;
  onView: () => void;
  onArchive: () => void;
  onDelete: () => void;
}

const ProductCard: React.FC<ProductCardProps> = ({ product, onEdit, onView, onArchive, onDelete }) => {
  return (
    <div className="group relative rounded-xl border border-border/60 bg-card hover:border-primary/40 hover:shadow-lg hover:shadow-primary/5 transition-all duration-200 p-5 flex flex-col gap-4">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-3 flex-1 min-w-0">
          <div className="h-10 w-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
            <Package className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="font-semibold text-foreground text-sm leading-tight truncate">{product.name}</div>
            <div className="text-xs font-mono text-muted-foreground">{product.code}</div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge status={product.status} size="sm" />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-8 w-8">
                <ChevronDown className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={onView}>
                <Eye className="h-4 w-4 mr-2" />View Details
              </DropdownMenuItem>
              <DropdownMenuItem onClick={onEdit}>
                <Edit className="h-4 w-4 mr-2" />Edit
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {product.status !== 'archived' && (
                <DropdownMenuItem onClick={onArchive} className="text-amber-400">
                  <Archive className="h-4 w-4 mr-2" />Archive
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={onDelete} className="text-destructive">
                <Trash2 className="h-4 w-4 mr-2" />Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">Type</span>
          <span className="text-foreground font-medium">{product.type || '—'}</span>
        </div>
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">Category</span>
          <span className="px-2 py-0.5 rounded bg-secondary text-secondary-foreground text-xs font-medium">
            {product.category}
          </span>
        </div>
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">Sales Price</span>
          <span className="font-mono font-semibold text-foreground">
            {formatCurrency(parseFloat(String(product.salesPrice)) || 0)}
          </span>
        </div>
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">Variants</span>
          <span className="text-muted-foreground">{product.variantsCount ?? 0}</span>
        </div>
      </div>

      <div className="pt-3 border-t border-border/60 flex items-center justify-between">
        <span className="text-xs text-muted-foreground">{formatDate(product.updatedAt)}</span>
        <Button size="sm" variant="outline" onClick={onEdit} className="h-7 text-xs">
          <Edit className="h-3 w-3 mr-1" />
          Edit
        </Button>
      </div>
    </div>
  );
};

export default AdminProducts;
